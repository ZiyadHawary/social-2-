const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const { createServer } = require("node:http");
const { randomBytes } = require("node:crypto");
let db, server, base, User, Code, a, b, c;
const codes = new Map();
const password = "test-Pass-123";
before(async () => {
  db = await MongoMemoryServer.create({
    instance: { args: ["--nounixsocket"] },
    binary: { version: "8.0.12" },
  });
  process.env.DB_URI = db.getUri();
  process.env.JWT_SECRET = randomBytes(48).toString("hex");
  process.env.REDIS_URL = "";
  await mongoose.connect(process.env.DB_URI);
  const { buildApp } = require("../dist/app.bootstrap");
  ({ User, Code } = require("../dist/DB/models/user"));
  server = createServer(
    buildApp(
      async (email, type, otp) => {
        codes.set(email + type, otp);
      },
      async (token) => ({
        email: "oauth@example.org",
        googleId: "sample",
        fName: "OAuth",
        lName: "Test",
      }),
    ),
  );

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + server.address().port;
});
after(async () => {
  server?.close();
  await mongoose.disconnect();
  await db?.stop();
});
async function api(method, path, user, body, status = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(user ? { authorization: "Bearer " + user.accessToken } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  assert.equal(
    response.status,
    status,
    method + " " + path + " " + text.slice(0, 100),
  );
  return text ? JSON.parse(text) : null;
}
async function account(fName) {
  const email = fName + "@example.org",
    data = { email, password, cPassword: password, fName, lName: "Test" };
  const { id } = await api("POST", "/auth/signup", null, data, 201);
  await api("POST", "/auth/login", null, { email, password }, 403);
  const code = codes.get(email + "confirm");
  await api("POST", "/auth/confirm", null, { email, code }, 204);
  await api("POST", "/auth/confirm", null, { email, code }, 400);
  return {
    id,
    email,
    ...(await api("POST", "/auth/login", null, { email, password })),
  };
}
test("signup, confirmation, one-use OTP and hashed passwords", async () => {
  a = await account("mariam");
  b = await account("omar");
  c = await account("ali");
  assert.notEqual((await User.findById(a.id)).password, password);
  await api(
    "POST",
    "/auth/login",
    null,
    { email: a.email, password: "wrong-pass" },
    401,
  );
  await api(
    "POST",
    "/auth/signup",
    null,
    { email: a.email, password, cPassword: password, fName: "a", lName: "b" },
    409,
  );
});
test("authentication and protected profile updates", async () => {
  await api("GET", "/users/me", null, null, 401);
  await api("PATCH", "/users/me", a, { isConfirmed: false }, 400);
  const u = await api("PATCH", "/users/me", a, {
    bio: "Hello",
    isPrivate: true,
  });
  assert.equal(u.password, undefined);
  assert.equal((await api("GET", "/users/" + a.id, b)).bio, undefined);
});
test("search, suggestions, private requests, accept and unfollow", async () => {
  assert.ok(
    (await api("GET", "/users/suggestions", b)).some((u) => u.id === a.id),
  );
  assert.equal(
    (await api("GET", "/users/search?q=mariam", b))[0].email,
    undefined,
  );
  const path = "/users/" + a.id + "/follow";
  assert.equal((await api("POST", path, b)).pending, true);
  await api("PATCH", "/users/requests/" + b.id, a, { accept: true }, 204);
  assert.equal((await api("GET", "/users/" + a.id, b)).bio, "Hello");
  await api("POST", path, b, null, 409);
  await api("DELETE", path, b, null, 204);
  assert.equal((await api("GET", "/users/following", b)).length, 0);
  await api("PATCH", "/users/me", a, { isPrivate: false });
  await api("POST", path, b);
});
test("refresh rotation, logout and replay protection", async () => {
  const data = { refreshToken: b.refreshToken };
  const fresh = await api("POST", "/auth/refresh", null, data);
  await api("POST", "/auth/refresh", null, data, 401);
  await api("POST", "/auth/logout", fresh, null, 204);
  await api("GET", "/users/me", fresh, null, 401);
  await api(
    "POST",
    "/auth/refresh",
    null,
    { refreshToken: fresh.refreshToken },
    401,
  );
  Object.assign(
    b,
    await api("POST", "/auth/login", null, { email: b.email, password }),
  );
});
test("expired reset OTP, password reset and old session invalidation", async () => {
  const email = c.email;
  await api("POST", "/auth/forgot", null, { email });
  await Code.updateMany({}, { expires: new Date(0) });
  const reset = {
    email,
    password: "new-password",
    code: codes.get(email + "reset"),
  };
  await api("POST", "/auth/reset", null, reset, 400);
  await api("POST", "/auth/forgot", null, { email });
  reset.code = codes.get(email + "reset");
  await api("POST", "/auth/reset", null, reset, 204);
  await api("GET", "/users/me", c, null, 401);
  Object.assign(
    c,
    await api("POST", "/auth/login", null, { email, password: reset.password }),
  );
});
test("Google account creation with injected identity verifier", async () => {
  const person = await api("POST", "/auth/google", null, {
    idToken: "test-only",
  });
  assert.equal(
    (await api("GET", "/users/me", person)).email,
    "oauth@example.org",
  );
});

test("reject invalid upload and missing cloud configuration", async () => {
  delete process.env.S3_BUCKET;
  delete process.env.FIREBASE_PROJECT;
  await api("POST", "/files", a, {}, 400);
  await api(
    "GET",
    "/files/" + require("node:crypto").randomUUID(),
    a,
    null,
    503,
  );
  await api("POST", "/push/test", a, { token: "example-device" }, 503);
  const { handler } = await import("../lambda/index.mjs");
  await assert.rejects(
    handler({ Records: [{ s3: { bucket: { name: "other" } } }] }),
    /Unexpected bucket/,
  );
});

let post, comment;
test("posts require authentication, reject forged authors and enforce ownership", async () => {
  await api("POST", "/posts", null, { content: "Hi" }, 401);
  await api("POST", "/posts", a, { createdBy: b.id, content: "Hi" }, 400);
  post = await api("POST", "/posts", a, { content: "Hi" }, 201);
  const path = "/posts/" + post._id;
  assert.equal((await api("GET", "/posts/mine", a))[0]._id, post._id);
  assert.equal((await api("GET", "/posts/mine", b)).length, 0);
  await api("PATCH", path, b, { content: "alter" }, 404);
  await api("DELETE", path, c, null, 404);
  await api("PATCH", path, a, { content: "updated" });
  assert.equal((await api("GET", path, b)).content, "updated");
  await api("PUT", path + "/like", b, { like: true });
  assert.equal(
    (await api("PUT", path + "/like", b, { like: true })).likes.length,
    1,
  );
});
test("comment author edits, stranger denied, post owner moderates", async () => {
  const input = { post_id: post._id, content: "comment" };
  comment = await api("POST", "/comments", b, input, 201);
  const path = "/comments/" + comment._id;
  await api("PATCH", path, a, { content: "change" }, 404);
  await api("PATCH", path, b, { content: "new" });
  assert.equal((await api("GET", path, a)).content, "new");
  assert.equal(
    (await api("GET", "/posts/" + post._id + "/comments", b)).length,
    1,
  );
  await api("DELETE", path, c, null, 403);
  await api("DELETE", path, a, null, 204);
  await api("GET", path, b, null, 404);
  const own = await api("POST", "/comments", b, input, 201);
  await api("DELETE", "/comments/" + own._id, b, null, 204);
});
test("private posts and deleted post comments stay hidden", async () => {
  const p = await api(
    "POST",
    "/posts",
    a,
    { content: "private", availability: "onlyMe" },
    201,
  );
  await api("GET", "/posts/" + p._id, b, null, 404);
  const x = await api(
    "POST",
    "/comments",
    a,
    { post_id: p._id, content: "test" },
    201,
  );
  await api("DELETE", "/posts/" + p._id, a, null, 204);
  await api("GET", "/comments/" + x._id, a, null, 404);
});

test("password change and account-wide logout end all sessions", async () => {
  const email = a.email;
  const other = await api("POST", "/auth/login", null, { email, password });
  await api(
    "PATCH",
    "/auth/password",
    a,
    { oldPassword: password, password: "new-Pass-789" },
    204,
  );
  await api("GET", "/users/me", other, null, 401);
  const current = await api("POST", "/auth/login", null, {
    email,
    password: "new-Pass-789",
  });
  await api("POST", "/auth/logout-all", current, null, 204);
  await api("GET", "/users/me", current, null, 401);
});
