// TC15: người dùng thường không gọi được API đăng nhập thay (impersonate) và không lấy được phiên của tài khoản khác.
// Chạy: npm test  (route handler và hàm authorize là mã thật; phiên đăng nhập và Prisma được giả lập)
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const SECRET = "tc15-local-test-secret";
process.env.NEXTAUTH_SECRET = SECRET;
delete process.env.AUTH_SECRET;
delete process.env.ADMIN_PASSWORD;
delete process.env.GITHUB_CLIENT_ID;

const USERS = {
  admin: { id: "tc15_admin", username: "tc15-admin", name: "TC15 Admin", email: null, role: "admin" },
  user: { id: "tc15_user", username: "tc15-user", name: "TC15 User", email: null, role: "user" },
  target: { id: "tc15_target", username: "tc15-target", name: "TC15 Target", email: null, role: "user" },
};
let session = null;
const asSession = (u, extra = {}) => ({ user: { id: u.id, name: u.name, role: u.role, ...extra }, expires: "2099-01-01" });

// Node nạp package CJS không có lớp tương thích __esModule như bundler của Next, nên đưa hàm default ra ngoài
for (const name of ["next-auth/providers/credentials", "next-auth/providers/github"]) {
  mock.module(name, { defaultExport: require(name).default });
}
mock.module("next-auth/next", { namedExports: { getServerSession: async () => session } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      user: {
        findUnique: async ({ where }) =>
          Object.values(USERS).find((u) => u.id === where.id || u.username === where.username) || null,
      },
    },
  },
});

const route = await import("../src/app/api/admin/impersonate/route.ts");
const { authOptions } = await import("../src/lib/auth.ts");
const credentials = authOptions.providers.find((p) => p.id === "credentials");
const authorize = (creds) => credentials.options.authorize(creds, {});

const post = (body) =>
  route.POST(new Request("http://localhost/api/admin/impersonate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
const sign = (payload, secret = SECRET) => crypto.createHmac("sha256", secret).update(payload).digest("hex");

test("chưa đăng nhập: POST bị từ chối 403, không có token", async () => {
  session = null;
  const res = await post({ userId: USERS.target.id });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.impersonateToken, undefined);
});

test("tài khoản thường: POST bị từ chối 403, không có token", async () => {
  session = asSession(USERS.user);
  const res = await post({ userId: USERS.target.id });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.match(body.error, /Admin access required/);
  assert.equal(body.impersonateToken, undefined);
});

test("tài khoản thường gửi kèm role=admin trong body vẫn bị từ chối", async () => {
  session = asSession(USERS.user);
  const res = await post({ userId: USERS.target.id, role: "admin" });
  assert.equal(res.status, 403);
});

test("tài khoản thường gọi DELETE (thoát đăng nhập thay) khi không ở phiên đăng nhập thay: 400", async () => {
  session = asSession(USERS.user);
  const res = await route.DELETE();
  assert.equal(res.status, 400);
  assert.equal((await res.json()).impersonateToken, undefined);
});

test("chưa đăng nhập gọi DELETE: 400", async () => {
  session = null;
  assert.equal((await route.DELETE()).status, 400);
});

test("token tự chế không có chữ ký đúng không đăng nhập được vào tài khoản đích", async () => {
  const forged = `${USERS.target.id}:${USERS.user.id}:${Date.now()}:${"0".repeat(64)}`;
  assert.equal(await authorize({ impersonateUserId: USERS.target.id, impersonateToken: forged }), null);
});

test("token ký bằng secret khác bị từ chối", async () => {
  const payload = `${USERS.target.id}:${USERS.admin.id}:${Date.now()}`;
  const token = `${payload}:${sign(payload, "secret-khac")}`;
  assert.equal(await authorize({ impersonateUserId: USERS.target.id, impersonateToken: token }), null);
});

test("token hợp lệ nhưng quá 5 phút bị từ chối", async () => {
  const payload = `${USERS.target.id}:${USERS.admin.id}:${Date.now() - 6 * 60 * 1000}`;
  const token = `${payload}:${sign(payload)}`;
  assert.equal(await authorize({ impersonateUserId: USERS.target.id, impersonateToken: token }), null);
});

test("đối chứng: admin lấy được token, token chỉ dùng cho đúng tài khoản đích", async () => {
  session = asSession(USERS.admin);
  const res = await post({ userId: USERS.target.id });
  assert.equal(res.status, 200);
  const { impersonateToken } = await res.json();
  // Dùng token của tài khoản đích để vào tài khoản khác: bị từ chối
  assert.equal(await authorize({ impersonateUserId: USERS.user.id, impersonateToken }), null);
  const user = await authorize({ impersonateUserId: USERS.target.id, impersonateToken });
  assert.equal(user.id, USERS.target.id);
  assert.equal(user.isImpersonating, true);
  assert.equal(user.originalAdminId, USERS.admin.id);
});
