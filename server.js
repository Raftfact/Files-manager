const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const connectPgSimple = require("connect-pg-simple");
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const session = require("express-session");
const helmet = require("helmet");
const multer = require("multer");
const { Pool } = require("pg");

const port = Number(process.env.PORT || 3000);
const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, "data", "uploads");
const sessionSecret = process.env.SESSION_SECRET;
const databaseUrl = process.env.DATABASE_URL;

if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error("SESSION_SECRET must contain at least 32 characters");
}
if (!databaseUrl) {
  throw new Error("DATABASE_URL must be set");
}

const pool = new Pool({ connectionString: databaseUrl });
const app = express();
const PgSessionStore = connectPgSimple(session);
const secureHeaders = helmet();
const insecureHeaders = helmet({
  contentSecurityPolicy: {
    directives: { "upgrade-insecure-requests": null },
  },
  strictTransportSecurity: false,
});

app.set("trust proxy", 1);
app.use((req, res, next) => {
  (req.secure ? secureHeaders : insecureHeaders)(req, res, next);
});
app.use(express.json({ limit: "16kb" }));
app.use(
  session({
    name: "raftfact.files.sid",
    secret: sessionSecret,
    store: new PgSessionStore({ pool, createTableIfMissing: true }),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: "auto",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  }),
);
app.use(express.static(path.join(__dirname, "public"), { index: "index.html" }));

const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadDir),
    filename: (_req, _file, callback) => callback(null, crypto.randomUUID()),
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 1, fieldSize: 1024 },
});

function csrfToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function requireCsrf(req, res, next) {
  const expected = req.session.csrfToken;
  const provided = req.get("x-csrf-token");
  if (!expected || !provided) {
    return res.status(403).json({ error: "Недействительный запрос. Обновите страницу." });
  }

  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  if (
    expectedBytes.length !== providedBytes.length ||
    !crypto.timingSafeEqual(expectedBytes, providedBytes)
  ) {
    return res.status(403).json({ error: "Недействительный запрос. Обновите страницу." });
  }
  next();
}

const requireAuth = asyncHandler(async (req, res, next) => {
  if (!req.session.userId) {
    return res.status(401).json({ error: "Войдите в аккаунт." });
  }
  const result = await pool.query(
    "SELECT id, email FROM users WHERE id = $1",
    [req.session.userId],
  );
  if (!result.rows[0]) {
    return res.status(401).json({ error: "Сессия истекла. Войдите снова." });
  }
  req.user = result.rows[0];
  next();
});

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}

async function rasterImageType(filePath) {
  const file = await fs.open(filePath, "r");
  const bytes = Buffer.alloc(12);
  try {
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (
      bytesRead >= 8 &&
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ) {
      return "image/png";
    }
    if (bytesRead >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
      return "image/jpeg";
    }
    if (
      bytesRead >= 6 &&
      ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))
    ) {
      return "image/gif";
    }
    if (
      bytesRead >= 12 &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP"
    ) {
      return "image/webp";
    }
    return null;
  } finally {
    await file.close();
  }
}

app.get(
  "/api/session",
  asyncHandler(async (req, res) => {
    if (!req.session.csrfToken) {
      req.session.csrfToken = csrfToken();
    }
    let user = null;
    if (req.session.userId) {
      const result = await pool.query("SELECT id, email FROM users WHERE id = $1", [
        req.session.userId,
      ]);
      user = result.rows[0] || null;
    }
    res.json({ user, csrfToken: req.session.csrfToken });
  }),
);

app.post(
  "/api/register",
  authLimiter,
  requireCsrf,
  asyncHandler(async (req, res) => {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    if (
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      password.length < 8 ||
      Buffer.byteLength(password, "utf8") > 72
    ) {
      return res.status(400).json({
        error: "Укажите корректную почту и пароль длиной от 8 до 72 байт.",
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    let result;
    try {
      result = await pool.query(
        "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email",
        [email, passwordHash],
      );
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({ error: "Аккаунт с такой почтой уже существует." });
      }
      throw error;
    }

    await regenerateSession(req);
    req.session.userId = result.rows[0].id;
    req.session.csrfToken = csrfToken();
    res.status(201).json({ user: result.rows[0], csrfToken: req.session.csrfToken });
  }),
);

app.post(
  "/api/login",
  authLimiter,
  requireCsrf,
  asyncHandler(async (req, res) => {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const result = await pool.query(
      "SELECT id, email, password_hash FROM users WHERE email = $1",
      [email],
    );
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Неверная почта или пароль." });
    }

    await regenerateSession(req);
    req.session.userId = user.id;
    req.session.csrfToken = csrfToken();
    res.json({
      user: { id: user.id, email: user.email },
      csrfToken: req.session.csrfToken,
    });
  }),
);

app.post("/api/logout", requireCsrf, (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("raftfact.files.sid", { httpOnly: true, sameSite: "lax" });
    res.status(204).end();
  });
});

app.get(
  "/api/files",
  requireAuth,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT id, original_name, size_bytes, share_token, created_at
       FROM files WHERE user_id = $1 ORDER BY created_at DESC`,
      [req.user.id],
    );
    res.json({ files: result.rows });
  }),
);

app.post(
  "/api/files",
  requireAuth,
  requireCsrf,
  (req, res, next) => {
    upload.single("file")(req, res, (error) => {
      if (error) return next(error);
      next();
    });
  },
  asyncHandler(async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Выберите файл для загрузки." });
    }
    const id = crypto.randomUUID();
    const shareToken = crypto.randomBytes(24).toString("base64url");
    const originalName = path.basename(req.file.originalname.replaceAll("\\", "/"));
    try {
      const imageType = await rasterImageType(req.file.path);
      await pool.query(
        `INSERT INTO files
           (id, user_id, storage_key, original_name, size_bytes, share_token, image_type)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, req.user.id, req.file.filename, originalName, req.file.size, shareToken, imageType],
      );
    } catch (error) {
      await fs.unlink(req.file.path);
      throw error;
    }
    res.status(201).json({
      file: {
        id,
        original_name: originalName,
        size_bytes: req.file.size,
        share_token: shareToken,
        created_at: new Date().toISOString(),
      },
    });
  }),
);

app.delete(
  "/api/files/:id",
  requireAuth,
  requireCsrf,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      "DELETE FROM files WHERE id = $1 AND user_id = $2 RETURNING storage_key",
      [req.params.id, req.user.id],
    );
    if (!result.rows[0]) {
      return res.status(404).json({ error: "Файл не найден." });
    }
    await fs.unlink(path.join(uploadDir, result.rows[0].storage_key));
    res.status(204).end();
  }),
);

app.get(
  "/api/shared/:token",
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      "SELECT original_name, size_bytes, image_type FROM files WHERE share_token = $1",
      [req.params.token],
    );
    if (!result.rows[0]) {
      return res.status(404).json({ error: "Ссылка не найдена или файл удалён." });
    }
    res.set("Cache-Control", "no-store");
    res.json({ file: result.rows[0] });
  }),
);

app.get(
  "/api/shared/:token/content",
  asyncHandler(async (req, res, next) => {
    const result = await pool.query(
      "SELECT storage_key, original_name, image_type FROM files WHERE share_token = $1",
      [req.params.token],
    );
    if (!result.rows[0]) {
      return res.status(404).send("Файл не найден.");
    }

    const filePath = path.join(uploadDir, result.rows[0].storage_key);
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "public, max-age=3600");
    if (result.rows[0].image_type) {
      return res.sendFile(filePath, {
        headers: {
          "Content-Type": result.rows[0].image_type,
          "Content-Disposition": "inline",
        },
      }, (error) => {
        if (error) next(error);
      });
    }
    res.download(filePath, result.rows[0].original_name, (error) => {
      if (error) next(error);
    });
  }),
);

app.get("/s/:token", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "share.html"));
});

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return res.status(status).json({
      error: status === 413 ? "Размер файла превышает лимит 100 МБ." : "Не удалось принять файл.",
    });
  }
  if (error.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Некорректный формат запроса." });
  }
  console.error(error);
  res.status(500).json({ error: "Внутренняя ошибка сервера." });
});

async function start() {
  await fs.mkdir(uploadDir, { recursive: true });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS files (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      storage_key TEXT NOT NULL UNIQUE,
      original_name TEXT NOT NULL,
      size_bytes BIGINT NOT NULL,
      share_token TEXT NOT NULL UNIQUE,
      image_type TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  app.listen(port, "0.0.0.0", () => {
    console.log(`File sharing service listening on port ${port}`);
  });
}

start().catch((error) => {
  console.error("Failed to start file sharing service:", error);
  process.exitCode = 1;
});
