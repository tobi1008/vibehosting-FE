import { NextResponse } from 'next/server';
import { backendFetch, requireAppNameAvailable } from '@/lib/backend';
import { allocationRequestFrom } from '@/lib/packages';
import { cloneTokenFor } from '@/lib/repoToken';

export async function POST(req: Request) {
  try {
    const body = await req.json();

    const guard = await requireAppNameAvailable(
      String(body?.app_name || '').trim(),
      allocationRequestFrom(body || {}, 'clean_db', { dbType: body?.db_type || 'mysql' }),
    );
    if (guard instanceof NextResponse) return guard;

    // Chuẩn hóa payload theo đặc tả
    const payload: {
      repo_url: string;
      app_name: string;
      app_domain: string;
      db_type: string;
      ai_provider?: string;
      github_token?: string | null;
    } = {
      repo_url: body.repo_url?.trim() || '',
      app_name: body.app_name?.trim() || '',
      app_domain: body.app_domain?.trim() || '',
      db_type: body.db_type || 'mysql',
      ai_provider: body.ai_provider || 'agy',
      github_token: body.github_token?.trim() || null,
    };

    // Repo công khai: không gửi token. Repo private: dùng token GitHub của user
    payload.github_token = await cloneTokenFor(guard.id, [payload.repo_url], payload.github_token);

    // Gửi yêu cầu tới backend POST /api/deploy-open-source
    const res = await backendFetch(`/api/deploy-open-source`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => null);
    return NextResponse.json(data || { status: res.statusText }, { status: res.status });
  } catch (err: any) {
    console.error('Error proxying deploy-open-source:', err);
    return NextResponse.json(
      { status: 'error', detail: `Lỗi kết nối máy chủ deploy: ${err?.message || err}` },
      { status: 500 }
    );
  }
}
