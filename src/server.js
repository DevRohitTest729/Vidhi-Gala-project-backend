require("dotenv").config();

const path = require("path");
const bcrypt = require("bcryptjs");

const { createDatabase } = require("./db");
const { createApp } = require("./app");

async function start() {
  let db;
  let server;

  try {
    const jwtSecret = process.env.JWT_SECRET;
    const adminUsername = process.env.ADMIN_USERNAME;
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!jwtSecret || jwtSecret.length < 32) {
      throw new Error(
        "JWT_SECRET must be configured with at least 32 characters."
      );
    }

    if (!adminUsername || !adminPassword || adminPassword.length < 12) {
      throw new Error(
        "ADMIN_USERNAME and an ADMIN_PASSWORD of at least 12 characters are required."
      );
    }

    db = await createDatabase({
      host: process.env.MYSQL_HOST || "localhost",
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || "root",
      password: process.env.MYSQL_PASSWORD || "",
      database: process.env.MYSQL_DATABASE || "scheduled_events"
    });

    let admin = await db.findUserByUsername(adminUsername);

    if (!admin) {
      const passwordHash = await bcrypt.hash(adminPassword, 12);

      await db.createUser(
        adminUsername,
        passwordHash,
        Date.now()
      );
    }

    await db.setUserRole(adminUsername, "admin");

    console.log(`Admin account ready: ${adminUsername}`);

    const uploadDir = path.resolve(
      process.env.UPLOAD_DIR || "./uploads"
    );

    const app = createApp({
      db,
      jwtSecret,
      uploadDir
    });

    const port = Number(process.env.PORT || 4000);

    server = app.listen(port, () => {
      console.log(`Scheduled Events API running on port ${port}`);
    });

    let shuttingDown = false;

    async function shutdown(signal) {
      if (shuttingDown) return;
      shuttingDown = true;

      console.log(`${signal} received. Shutting down...`);

      server.close(async () => {
        try {
          await db.close();
          console.log("Database connection closed.");
          process.exit(0);
        } catch (error) {
          console.error("Shutdown error:", error);
          process.exit(1);
        }
      });

      setTimeout(() => {
        console.error("Forced shutdown after timeout.");
        process.exit(1);
      }, 10000).unref();
    }

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
  } catch (error) {
    console.error("Could not start the Events API:", error.message);

    if (db) {
      await db.close().catch(() => {});
    }

    process.exit(1);
  }
}

start();