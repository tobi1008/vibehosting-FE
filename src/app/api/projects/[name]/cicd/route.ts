import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { Octokit } from '@octokit/rest';
import { backendFetch, getBackendBaseUrl, requireAppAccess } from '@/lib/backend';
import { logActivity } from '@/lib/activity';

function webhookConfig(url: string) {
  return {
    url,
    content_type: 'json',
    insecure_ssl: '0',
    // Cùng giá trị GITHUB_WEBHOOK_SECRET với backend; GitHub dùng nó để ký X-Hub-Signature-256
    ...(process.env.GITHUB_WEBHOOK_SECRET ? { secret: process.env.GITHUB_WEBHOOK_SECRET } : {}),
  };
}

/** Các repo GitHub của project (fullstack có be_repo_url và fe_repo_url), không trùng lặp */
function projectRepoUrls(project: { repo_url?: string | null; be_repo_url?: string | null; fe_repo_url?: string | null } | null): string[] {
  if (!project) return [];
  const urls = [project.repo_url, project.be_repo_url, project.fe_repo_url]
    .map((u) => (u || '').trim())
    .filter((u) => u.includes('github.com'));
  const seen = new Set<string>();
  return urls.filter((u) => {
    const key = u.replace(/\.git$/, '').replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseGitHubRepoUrl(repoUrl: string): { owner: string; repo: string } | null {
  try {
    const match = repoUrl.match(/github\.com[:/]([^/]+)\/([^/.]+)/);
    if (match) {
      return { owner: match[1], repo: match[2].replace(/\.git$/, '') };
    }
  } catch (e) {
    console.error('Error parsing repo URL:', e);
  }
  return null;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ name: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as any)?.id;
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { name: appName } = await context.params;

    const access = await requireAppAccess(appName);
    if (access instanceof NextResponse) return access;

    // Get backend config
    let autoCicd = false;
    try {
      const res = await backendFetch(`/api/apps/${appName}/config`);
      if (res.ok) {
        const data = await res.json();
        if (data && data.data && typeof data.data.auto_cicd === 'boolean') {
          autoCicd = data.data.auto_cicd;
        } else if (data && typeof data.auto_cicd === 'boolean') {
          autoCicd = data.auto_cicd;
        }
      }
    } catch (e) {
      console.error(`Error fetching backend config for ${appName}:`, e);
    }

    // Check user github token and project
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { githubToken: true, githubUsername: true },
    });

    const project = await prisma.project.findFirst({
      where: { app_name: appName },
    });

    const hasGithubToken = Boolean(user?.githubToken);
    const targetWebhookUrl = `${getBackendBaseUrl()}/api/webhooks/github/${appName}`;

    // If project has auto_cicd as false in database, always enforce false and sync backend
    if (project && !project.auto_cicd) {
      if (autoCicd) {
        autoCicd = false;
        backendFetch(`/api/apps/${appName}/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ auto_cicd: false }),
        }).catch(() => {});
      }
    } else if (project?.auto_cicd && user?.githubToken && project?.repo_url) {
      // If user enabled auto_cicd, verify real webhook status on GitHub
      const repoInfo = parseGitHubRepoUrl(project.repo_url);
      if (repoInfo) {
        try {
          const octokit = new Octokit({ auth: user.githubToken });
          const { data: webhooks } = await octokit.rest.repos.listWebhooks({
            owner: repoInfo.owner,
            repo: repoInfo.repo,
          });
          const hasActiveHook = webhooks.some(
            (h: any) => h.config?.url === targetWebhookUrl && h.active
          );

          // Webhook tạo trước khi có secret: bổ sung secret để backend xác minh được chữ ký
          const unsignedHook = webhooks.find(
            (h: any) => h.config?.url === targetWebhookUrl && h.active && !h.config?.secret
          );
          if (unsignedHook && process.env.GITHUB_WEBHOOK_SECRET) {
            await octokit.rest.repos.updateWebhook({
              owner: repoInfo.owner,
              repo: repoInfo.repo,
              hook_id: unsignedHook.id,
              config: webhookConfig(targetWebhookUrl),
            }).catch((e: any) => console.error('Failed to add webhook secret:', e));
          }

          if (!hasActiveHook) {
            autoCicd = false;
            backendFetch(`/api/apps/${appName}/config`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ auto_cicd: false }),
            }).catch(() => {});
            await prisma.project.update({
              where: { id: project.id },
              data: { auto_cicd: false },
            }).catch(() => {});
          } else {
            autoCicd = true;
          }
        } catch (e) {
          // If token doesn't have permissions, respect database auto_cicd
        }
      }
    }

    return NextResponse.json({
      success: true,
      auto_cicd: autoCicd,
      hasGithubToken,
      githubUsername: user?.githubUsername || null,
    });
  } catch (error) {
    console.error('Failed to get CI/CD state:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ name: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as any)?.id;
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { name: appName } = await context.params;

    const access = await requireAppAccess(appName);
    if (access instanceof NextResponse) return access;
    const body = await req.json();
    const { auto_cicd } = body;

    if (typeof auto_cicd !== 'boolean') {
      return NextResponse.json({ error: 'auto_cicd must be a boolean' }, { status: 400 });
    }

    const targetWebhookUrl = `${getBackendBaseUrl()}/api/webhooks/github/${appName}`;

    // 1. Update backend config first
    const backendRes = await backendFetch(`/api/apps/${appName}/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_cicd }),
    });

    if (!backendRes.ok) {
      const errData = await backendRes.json().catch(() => ({}));
      return NextResponse.json(
        { error: errData.detail || errData.message || 'Không thể cập nhật cấu hình trên máy chủ' },
        { status: backendRes.status }
      );
    }

    // 2. Automate GitHub Webhook via User's GitHub Token
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { githubToken: true, githubUsername: true },
    });

    const project = await prisma.project.findFirst({
      where: { app_name: appName },
    });

    if (project) {
      await prisma.project.update({
        where: { id: project.id },
        data: { auto_cicd },
      }).catch((e) => console.error('Failed to update project auto_cicd:', e));
      await logActivity({ userId: project.userId, actorId: access.id, action: 'cicd', target: appName, detail: auto_cicd ? 'Bật Auto CI/CD' : 'Tắt Auto CI/CD' });
    }

    let webhookSynced = false;
    let githubNotice = '';

    // App fullstack có 2 repo: webhook phải có ở cả repo backend lẫn frontend, push vào repo nào cũng deploy lại
    const repoUrls = projectRepoUrls(project);
    if (!user?.githubToken) {
      githubNotice = 'Chưa liên kết GitHub Token tại trang Profile. Webhook chưa được tự động đăng ký lên GitHub.';
    } else if (repoUrls.length === 0) {
      githubNotice = 'Không tìm thấy thông tin GitHub repository của dự án.';
    } else {
      const octokit = new Octokit({ auth: user.githubToken });
      const notices: string[] = [];
      let synced = 0;
      for (const repoUrl of repoUrls) {
        const repoInfo = parseGitHubRepoUrl(repoUrl);
        if (!repoInfo) {
          notices.push(`Không thể phân tích owner/repo từ URL: ${repoUrl}`);
          continue;
        }
        const { owner, repo } = repoInfo;
        try {
          const { data: webhooks } = await octokit.rest.repos.listWebhooks({ owner, repo });
          const existingHook = webhooks.find((hook: any) => hook.config?.url === targetWebhookUrl);

          if (auto_cicd) {
            if (existingHook) {
              // Luôn cập nhật config để webhook cũ (tạo trước khi có secret) cũng được ký
              await octokit.rest.repos.updateWebhook({
                owner,
                repo,
                hook_id: existingHook.id,
                active: true,
                config: webhookConfig(targetWebhookUrl),
              });
            } else {
              await octokit.rest.repos.createWebhook({
                owner,
                repo,
                name: 'web',
                active: true,
                events: ['push'],
                config: webhookConfig(targetWebhookUrl),
              });
            }
          } else if (existingHook && existingHook.active) {
            await octokit.rest.repos.updateWebhook({ owner, repo, hook_id: existingHook.id, active: false });
          }
          synced += 1;
        } catch (githubErr: any) {
          console.error('GitHub Webhook automated sync error:', githubErr);
          if (githubErr.status === 404 || githubErr.status === 403) {
            notices.push(`Không thể tự cài Webhook lên repo ${owner}/${repo} (Token không có quyền quản trị hoặc repo thuộc tài khoản khác).`);
          } else {
            notices.push(`Lỗi đồng bộ GitHub (${owner}/${repo}): ${githubErr.message || 'Không xác định'}`);
          }
        }
      }
      webhookSynced = synced === repoUrls.length;
      githubNotice = notices.join(' ');
    }

    let message = auto_cicd
      ? 'Đã kích hoạt Auto Deploy (Webhook).'
      : 'Đã tắt Auto Deploy (Webhook).';

    if (webhookSynced && auto_cicd) {
      message = 'Đã kích hoạt Auto Deploy và tự động cài đặt Webhook trên GitHub thành công!';
    } else if (webhookSynced && !auto_cicd) {
      message = 'Đã tắt Auto Deploy và hủy kích hoạt Webhook trên GitHub.';
    } else if (githubNotice) {
      message = `${message} (${githubNotice})`;
    }

    return NextResponse.json({
      success: true,
      auto_cicd,
      webhookSynced,
      message,
      hasGithubToken: Boolean(user?.githubToken),
    });
  } catch (error) {
    console.error('Failed to update CI/CD state:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
