import { NextResponse } from 'next/server';
import { backendFetch, requireAppNameAvailable } from '@/lib/backend';
import { allocationRequestFrom } from '@/lib/packages';
import { cloneTokenFor } from '@/lib/repoToken';

export async function POST(req: Request) {
  try {
    const body = await req.json();

    const guard = await requireAppNameAvailable(
      String(body?.app_name || '').trim(),
      allocationRequestFrom(body || {}, 'monorepo', { hasFrontend: Boolean(body?.fe_domain) }),
    );
    if (guard instanceof NextResponse) return guard;

    // Repo công khai: không gửi token. Repo private: dùng token GitHub của user
    const token = await cloneTokenFor(guard.id, [body?.repo_url], body?.github_token);
    if (token) body.github_token = token;
    else delete body.github_token;

    const res = await backendFetch(`/api/deploy-monorepo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => null);
    return NextResponse.json(data || { status: res.statusText }, { status: res.status });
  } catch (err: any) {
    console.error('Error proxying deploy-monorepo:', err);
    return NextResponse.json(
      { status: 'error', detail: `Lỗi kết nối máy chủ deploy: ${err?.message || err}` },
      { status: 500 }
    );
  }
}
