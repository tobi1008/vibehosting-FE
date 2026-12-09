import { getOrRefreshUserGithubToken } from '@/lib/githubToken';

const GITHUB_REPO = /github\.com\/([^/]+)\/([^/?#]+)/;

/** true khi GitHub trả repo mà không cần đăng nhập (repo công khai) */
export async function isRepoPublic(repoUrl?: string | null): Promise<boolean> {
  if (!repoUrl) return false;
  try {
    const match = repoUrl.trim().replace(/\.git$/, '').match(GITHUB_REPO);
    if (!match) return false;
    const [, owner, repo] = match;
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: { 'User-Agent': 'VibeHosting' },
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

/**
 * Token GitHub gửi cho backend để clone.
 * - Mọi repo đều công khai (hoặc không phải GitHub): không gửi token.
 * - Có repo private: dùng token trình duyệt gửi lên, nếu không có thì lấy token GitHub đã kết nối của user,
 *   để clone không phụ thuộc vào ô "Private" hay bản trang cũ trong trình duyệt.
 */
export async function cloneTokenFor(
  userId: string,
  repoUrls: Array<string | null | undefined>,
  clientToken?: string | null,
): Promise<string | null> {
  const githubRepos = repoUrls.filter((u): u is string => !!u && GITHUB_REPO.test(u));
  if (githubRepos.length === 0) return null;

  const publicFlags = await Promise.all(githubRepos.map((u) => isRepoPublic(u)));
  if (publicFlags.every(Boolean)) return null;

  const fromClient = clientToken?.trim();
  if (fromClient) return fromClient;

  const stored = await getOrRefreshUserGithubToken(userId);
  if (!stored.token) {
    console.warn(`[GitHub Token] User ${userId} deploy repo private nhưng chưa kết nối GitHub.`);
  }
  return stored.token || null;
}
