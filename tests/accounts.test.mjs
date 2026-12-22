// UC01, UC14: đăng ký, đăng nhập và quyền quản trị người dùng, gói hosting.
// Chạy: npm test  (route handler và hàm authorize là mã thật; phiên đăng nhập và Prisma được giả lập)
import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import bcrypt from "bcryptjs";

const require = createRequire(import.meta.url);

process.env.NEXTAUTH_SECRET = "accounts-local-test-secret";
delete process.env.AUTH_SECRET;
delete process.env.ADMIN_PASSWORD;
delete process.env.GITHUB_CLIENT_ID;

let session = null;
let users = [];
const as = (role) => { session = role && { user: { id: `t_${role}`, name: role, role }, expires: "2099-01-01" }; };

for (const name of ["next-auth/providers/credentials", "next-auth/providers/github"]) {
  mock.module(name, { defaultExport: require(name).default });
}
mock.module("next-auth/next", { namedExports: { getServerSession: async () => session } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      user: {
        findUnique: async ({ where }) =>
          users.find((u) => (where.id ? u.id === where.id : where.username ? u.username === where.username : u.email === where.email)) || null,
        // Trả đúng các cột mà route yêu cầu trong select, nên route lấy thừa password thì ca kiểm thử sẽ phát hiện
        findMany: async ({ select }) =>
          users.map((u) => Object.fromEntries(Object.keys(select).map((k) => [k, u[k] ?? null]))),
        create: async ({ data }) => {
          const user = { id: `t_${users.length + 1}`, ...data };
          users.push(user);
          return { id: user.id, username: user.username, role: user.role };
        },
      },
      package: { findMany: async () => [] },
    },
  },
});

const register = await import("../src/app/api/auth/register/route.ts");
const adminUsers = await import("../src/app/api/admin/users/route.ts");
const adminPackages = await import("../src/app/api/admin/packages/route.ts");
const { authOptions } = await import("../src/lib/auth.ts");
const login = (username, password) =>
  authOptions.providers.find((p) => p.id === "credentials").options.authorize({ username, password }, {});
const json = (body) => new Request("http://localhost/api", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

beforeEach(() => { users = []; as(null); });

test("UC01-AC1: đăng ký username mới thì tạo tài khoản user, mật khẩu lưu dạng bcrypt", async () => {
  const res = await register.POST(json({ username: "sinhvien", password: "mat-khau-1", role: "admin" }));
  assert.equal(res.status, 201);
  assert.equal(users[0].role, "user");
  assert.notEqual(users[0].password, "mat-khau-1");
  assert.ok(await bcrypt.compare("mat-khau-1", users[0].password));
});

test("UC01-AC1: đăng ký trùng username bị từ chối 409", async () => {
  await register.POST(json({ username: "sinhvien", password: "mat-khau-1" }));
  assert.equal((await register.POST(json({ username: "sinhvien", password: "mat-khau-2" }))).status, 409);
  assert.equal(users.length, 1);
});

test("UC01-AC2: sai mật khẩu và tài khoản không tồn tại trả cùng một kết quả", async () => {
  await register.POST(json({ username: "sinhvien", password: "mat-khau-1" }));
  assert.equal((await login("sinhvien", "mat-khau-1")).role, "user");
  assert.equal(await login("sinhvien", "sai-mat-khau"), null);
  assert.equal(await login("khong-ton-tai", "sai-mat-khau"), null);
});

test("UC14-AC1: người dùng thường và khách không xem, không tạo được người dùng", async () => {
  for (const role of [null, "user"]) {
    as(role);
    assert.equal((await adminUsers.GET()).status, 403);
    assert.equal((await adminUsers.POST(json({ username: "moi", password: "mat-khau-1", role: "admin" }))).status, 403);
  }
  assert.equal(users.length, 0);
});

test("UC14-AC1: người dùng thường không quản lý được gói hosting", async () => {
  as("user");
  assert.equal((await adminPackages.POST(json({ name: "Gói lậu" }))).status, 403);
});

test("UC14-AC2: admin xem được danh sách người dùng, không kèm mật khẩu", async () => {
  await register.POST(json({ username: "sinhvien", password: "mat-khau-1" }));
  as("admin");
  const res = await adminUsers.GET();
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.equal(list[0].username, "sinhvien");
  assert.ok(!("password" in list[0]));
});
