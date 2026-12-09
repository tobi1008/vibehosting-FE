import { NextResponse } from 'next/server';
import { backendFetch, requireAppNameAvailable } from '@/lib/backend';
import { allocationRequestFrom } from '@/lib/packages';
import { cloneTokenFor } from '@/lib/repoToken';

export async function POST(req: Request) {
  try {
    const formData = await req.formData();

    const guard = await requireAppNameAvailable(
      String(formData.get('app_name') || '').trim(),
      allocationRequestFrom(formData, 'fullstack'),
    );
    if (guard instanceof NextResponse) return guard;

    // Cả hai repo công khai: không gửi token. Có repo private: dùng token GitHub của user
    const token = await cloneTokenFor(
      guard.id,
      [formData.get('be_repo_url') as string | null, formData.get('fe_repo_url') as string | null],
      formData.get('github_token') as string | null,
    );
    if (token) formData.set('github_token', token);
    else formData.delete('github_token');

    const res = await backendFetch(`/api/deploy-fullstack`, {
      method: 'POST',
      body: formData,
    });

    const data = await res.json().catch(() => null);
    return NextResponse.json(data || { status: res.statusText }, { status: res.status });
  } catch (err: any) {
    console.error('Error proxying deploy-fullstack:', err);
    return NextResponse.json(
      { status: 'error', detail: `Lỗi kết nối máy chủ deploy: ${err?.message || err}` },
      { status: 500 }
    );
  }
}
