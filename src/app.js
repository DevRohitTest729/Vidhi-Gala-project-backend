const path = require("path");
const fs = require("fs");
const { randomUUID } = require("crypto");
const bcrypt = require("bcryptjs");
const express = require("express");
const jwt = require("jsonwebtoken");
const multer = require("multer");

const MAX_PHOTOS = 10;
const MAX_FILE_SIZE = 5 * 1024 * 1024;

const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp"
];

function parsePublishAt(value) {
  if (typeof value !== "string") return null;

  // Require an ISO datetime with an explicit timezone.
  const isoPattern =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

  if (!isoPattern.test(value)) return null;

  const timestamp = Date.parse(value);

  if (!Number.isFinite(timestamp)) return null;

  return timestamp;
}

function isValidTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat("en-US", {
      timeZone
    });

    return true;
  } catch {
    return false;
  }
}

function formatInTimeZone(timestamp, timeZone) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short"
  }).format(new Date(timestamp));
}

function removeFiles(files, uploadDir) {
  for (const file of files || []) {
    const fullPath = path.resolve(uploadDir, file.filename);

    if (!fullPath.startsWith(path.resolve(uploadDir) + path.sep)) {
      continue;
    }

    try {
      fs.unlinkSync(fullPath);
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.error("Could not remove uploaded file:", error.message);
      }
    }
  }
}

function removePhotoUrls(photos, uploadDir) {
  for (const photo of photos || []) {
    if (typeof photo !== "string") continue;

    const filename = path.basename(photo);
    const fullPath = path.resolve(uploadDir, filename);

    if (!fullPath.startsWith(path.resolve(uploadDir) + path.sep)) {
      continue;
    }

    try {
      fs.unlinkSync(fullPath);
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.error("Could not remove photo:", error.message);
      }
    }
  }
}

function buildCategoryTree(categories) {
  const map = new Map();

  for (const category of categories) {
    map.set(category.id, {
      id: category.id,
      name: category.name,
      parentId: category.parentId,
      children: []
    });
  }

  const roots = [];

  for (const category of map.values()) {
    if (category.parentId === null) {
      roots.push(category);
    } else {
      const parent = map.get(category.parentId);

      if (parent) {
        parent.children.push(category);
      } else {
        roots.push(category);
      }
    }
  }

  return roots;
}

function createApp({ db, jwtSecret, uploadDir }) {
  const app = express();

  fs.mkdirSync(uploadDir, { recursive: true });

  app.use(express.json({ limit: "1mb" }));

  app.use(
    "/uploads",
    express.static(uploadDir, {
      dotfiles: "deny",
      index: false
    })
  );

  const storage = multer.diskStorage({
    destination: (req, file, callback) => {
      callback(null, uploadDir);
    },

    filename: (req, file, callback) => {
      const extension =
        file.mimetype === "image/jpeg"
          ? ".jpg"
          : file.mimetype === "image/png"
            ? ".png"
            : ".webp";

      callback(null, `${randomUUID()}${extension}`);
    }
  });

  const upload = multer({
    storage,
    limits: {
      files: MAX_PHOTOS,
      fileSize: MAX_FILE_SIZE
    },
    fileFilter: (req, file, callback) => {
      if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
        return callback(new Error("Only JPEG, PNG and WEBP images are allowed."));
      }

      callback(null, true);
    }
  });

  // function authenticate(req, res, next) {
  //   const header = req.headers.authorization;

  //   if (!header || !header.startsWith("Bearer ")) {
  //     return res.status(401).json({
  //       message: "Authentication token is required."
  //     });
  //   }

  //   const token = header.substring(7);

  //   try {
  //     const payload = jwt.verify(token, jwtSecret);

  //     req.userId = payload.sub;
  //     req.username = payload.username;
  //     req.role = payload.role || "user";

  //     next();
  //   } catch {
  //     return res.status(401).json({
  //       message: "Invalid or expired token."
  //     });
  //   }
  // }

  async function authenticate(req, res, next) {
    const header = req.headers.authorization;

    if (!header || !header.startsWith("Bearer ")) {
      return res.status(401).json({
        code: "AUTH_REQUIRED",
        message: "Authentication token is required."
      });
    }

    const token = header.substring(7);

    try {
      const payload = jwt.verify(token, jwtSecret);

      // Tokens without a session ID are no longer accepted.
      if (!payload.sid || !payload.sub) {
        return res.status(401).json({
          code: "SESSION_INVALID",
          message: "Your session is invalid. Please log in again."
        });
      }

      // Check whether this is still the latest login session.
      const currentSession = await db.getUserSession(payload.sub);

      if (!currentSession || currentSession !== payload.sid) {
        return res.status(401).json({
          code: "SESSION_REPLACED",
          message: "Your account was logged in on another device. Please log in again."
        });
      }

      req.userId = payload.sub;
      req.username = payload.username;
      req.role = payload.role || "user";

      next();
    } catch (error) {
      if (error.name === "JsonWebTokenError" ||
        error.name === "TokenExpiredError") {
        return res.status(401).json({
          code: "SESSION_INVALID",
          message: "Your session has expired or is invalid. Please log in again."
        });
      }

      next(error);
    }
  }







  function requireAdmin(req, res, next) {
    if (req.role !== "admin") {
      return res.status(403).json({
        message: "Admin access required."
      });
    }

    next();
  }



  app.get(
    "/api/admin/users",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        const users = await db.listAllUsers();

        return res.json({
          users
        });
      } catch (error) {
        next(error);
      }
    }
  );


  function validId(value) {
    return /^\d+$/.test(String(value)) &&
      Number.isSafeInteger(Number(value)) &&
      Number(value) > 0;
  }

  function getTimeZone(req, res) {
    const timeZone = req.query.timeZone || "UTC";

    if (
      typeof timeZone !== "string" ||
      !isValidTimeZone(timeZone)
    ) {
      res.status(400).json({
        message: "Invalid timezone. Use an IANA timezone, such as Asia/Kolkata."
      });

      return null;
    }

    return timeZone;
  }

  function formatEvent(event, timeZone) {
    return {
      ...event,
      publishAtUtc: new Date(event.publishAt).toISOString(),
      publishAtLocal: formatInTimeZone(event.publishAt, timeZone),
      createdAtUtc: new Date(event.createdAt).toISOString(),
      createdAtLocal: formatInTimeZone(event.createdAt, timeZone)
    };
  }


  // -------------------------
  // REGISTER
  // -------------------------

  app.post("/api/auth/register", async (req, res, next) => {
    try {
      const { username, password } = req.body;

      if (
        typeof username !== "string" ||
        username.trim().length < 3 ||
        username.trim().length > 80
      ) {
        return res.status(400).json({
          message: "Username must contain 3 to 80 characters."
        });
      }

      if (
        typeof password !== "string" ||
        password.length < 8 ||
        password.length > 128
      ) {
        return res.status(400).json({
          message: "Password must contain 8 to 128 characters."
        });
      }

      const normalizedUsername = username.trim();

      const existingUser = await db.findUserByUsername(
        normalizedUsername
      );

      if (existingUser) {
        return res.status(409).json({
          message: "Username already exists."
        });
      }

      const passwordHash = await bcrypt.hash(password, 12);

      const userId = await db.createUser(
        normalizedUsername,
        passwordHash,
        Date.now()
      );

      return res.status(201).json({
        message: "User registered successfully.",
        user: {
          id: userId,
          username: normalizedUsername,
          role: "user"
        }
      });
    } catch (error) {
      next(error);
    }
  });

  // -------------------------
  // LOGIN
  // -------------------------

  app.post("/api/auth/login", async (req, res, next) => {

    try {

      const { username, password } = req.body;

      if (
        typeof username !== "string" ||
        typeof password !== "string" ||
        !username.trim() ||
        !password
      ) {
        return res.status(400).json({
          message: "Username and password are required."
        });
      }

      const user = await db.findUserByUsername(username.trim());
      if (!user) {
        return res.status(401).json({
          message: "Invalid username or password."
        });
      }
      const validPassword = await bcrypt.compare(
        password,
        user.password_hash
      );
      if (!validPassword) {
        return res.status(401).json({
          message: "Invalid username or password."
        });
      }
      // Generate a unique session ID for this login.
      const sessionId = randomUUID();

      // Replace the previous device's session.
      await db.setUserSession(user.id, sessionId);

      // Generate JWT containing the new session ID.
      const token = jwt.sign(
        {
          sub: String(user.id),
          username: user.username,
          role: user.role,
          sid: sessionId
        },
        jwtSecret,
        {
          expiresIn: "1h"
        }
      );



      return res.json({
        message: "Login successful.",
        token,
        user: {
          id: Number(user.id),
          username: user.username,
          role: user.role
        }
      });
    } catch (error) {
      next(error);
    }
  });


  // -------------------------
  // CHECK ACTIVE SESSION
  // -------------------------

  app.get(
    "/api/auth/session",
    authenticate,
    (req, res) => {
      return res.json({
        authenticated: true,
        user: {
          id: Number(req.userId),
          username: req.username,
          role: req.role
        }
      });
    }
  );


  //  //=====get categories for event creation=====

  app.get("/api/categories", async (req, res, next) => {
    try {
      const categories = await db.listCategories();

      return res.json({
        count: categories.length,
        categories: buildCategoryTree(categories)
      });
    } catch (error) {
      next(error);
    }
  });


  // -------------------------
  // CREATE EVENT
  // -------------------------

  app.post(
    "/api/events",
    authenticate,
    upload.array("photos", MAX_PHOTOS),
    async (req, res, next) => {
      try {
        const uploadedFiles = req.files || [];
        const {
          title,
          description,
          category,
          categoryId,
          publishAt
        } = req.body;

        const cleanTitle =
          typeof title === "string" ? title.trim() : "";

        const cleanDescription =
          typeof description === "string" ? description.trim() : "";

        if (!cleanTitle || cleanTitle.length > 160) {
          removeFiles(uploadedFiles, uploadDir);

          return res.status(400).json({
            message: "Title is required and must be at most 160 characters."
          });
        }

        if (!cleanDescription || cleanDescription.length > 5000) {
          removeFiles(uploadedFiles, uploadDir);

          return res.status(400).json({
            message: "Description is required and must be at most 5000 characters."
          });
        }

        if (!Array.isArray(uploadedFiles) || uploadedFiles.length === 0) {
          return res.status(400).json({
            message: "At least one photo is required."
          });
        }

        const publishTimestamp = parsePublishAt(publishAt);

        if (publishTimestamp === null) {
          removeFiles(uploadedFiles, uploadDir);

          return res.status(400).json({
            message: "publishAt must be an ISO datetime with a timezone offset, for example 2027-01-10T10:00:00+05:30."
          });
        }

        let selectedCategory = null;

        if (categoryId !== undefined && categoryId !== "") {
          if (!validId(categoryId)) {
            removeFiles(uploadedFiles, uploadDir);

            return res.status(400).json({
              message: "Invalid categoryId."
            });
          }

          selectedCategory = await db.findCategory(Number(categoryId));

          if (!selectedCategory) {
            removeFiles(uploadedFiles, uploadDir);

            return res.status(400).json({
              message: "Selected category does not exist."
            });
          }
        }

        const categoryName = selectedCategory
          ? selectedCategory.name
          : typeof category === "string"
            ? category.trim()
            : "";

        if (!categoryName || categoryName.length > 80) {
          removeFiles(uploadedFiles, uploadDir);

          return res.status(400).json({
            message: "Category is required and must be at most 80 characters."
          });
        }

        const photos = uploadedFiles.map(
          (file) => `/uploads/${file.filename}`
        );

        const eventId = await db.insertEvent({
          userId: req.userId,
          title: cleanTitle,
          description: cleanDescription,
          category: categoryName,
          categoryId: selectedCategory ? selectedCategory.id : null,
          publishAt: publishTimestamp,
          photos,
          createdAt: Date.now()
        });

        return res.status(201).json({
          message: "Event created successfully.",
          event: {
            id: eventId,
            title: cleanTitle,
            description: cleanDescription,
            category: categoryName,
            categoryId: selectedCategory ? selectedCategory.id : null,
            publishAt: new Date(publishTimestamp).toISOString(),
            photos
          }
        });
      } catch (error) {
        removeFiles(req.files || [], uploadDir);
        next(error);
      }
    }
  );

  // -------------------------
  // PUBLIC EVENT LIST
  // -------------------------

  app.get("/api/events", async (req, res, next) => {
    try {
      const timeZone = getTimeZone(req, res);

      if (!timeZone) return;

      const events = await db.listPublishedEvents(Date.now());

      return res.json({
        timeZone,
        count: events.length,
        events: events.map((event) =>
          formatEvent(event, timeZone)
        )
      });
    } catch (error) {
      next(error);
    }
  });

  // -------------------------
  // MY UPLOADED EVENTS
  // -------------------------

  app.get(
    "/api/my/events",
    authenticate,
    async (req, res, next) => {
      try {
        const timeZone = getTimeZone(req, res);

        if (!timeZone) return;

        const events = await db.listUserEvents(req.userId);

        return res.json({
          timeZone,
          count: events.length,
          events: events.map(event =>
            formatEvent(event, timeZone)
          )
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // -------------------------
  // USER DELETE EVENT
  // -------------------------

  app.delete(
    "/api/events/:id",
    authenticate,
    async (req, res, next) => {
      try {
        if (!validId(req.params.id)) {
          return res.status(400).json({
            message: "Invalid event ID."
          });
        }

        const event = await db.findEvent(
          Number(req.params.id),
          req.userId
        );

        if (!event) {
          return res.status(404).json({
            message: "Event not found."
          });
        }

        const deleted = await db.deleteEvent(
          Number(req.params.id),
          req.userId
        );

        if (!deleted) {
          return res.status(404).json({
            message: "Event not found."
          });
        }

        removePhotoUrls(event.photos, uploadDir);

        return res.json({
          message: "Event deleted successfully."
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // =========================================
  // ADMIN EVENT APIs
  // =========================================



  // DELETE SELECTED EVENT PHOTOS
  app.delete(
    "/api/admin/events/:id/photos",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        if (!validId(req.params.id)) {
          return res.status(400).json({
            message: "Invalid event ID."
          });
        }

        const { photos } = req.body;

        if (
          !Array.isArray(photos) ||
          photos.length === 0 ||
          photos.length > MAX_PHOTOS
        ) {
          return res.status(400).json({
            message: "Select at least one photo."
          });
        }

        // Accept only individual paths from the uploads directory.
        const validPhotos = photos.every(
          (photo) =>
            typeof photo === "string" &&
            photo.startsWith("/uploads/") &&
            photo === `/uploads/${path.basename(photo)}`
        );

        if (!validPhotos || new Set(photos).size !== photos.length) {
          return res.status(400).json({
            message: "Invalid or duplicate photo paths."
          });
        }

        const result = await db.removeEventPhotos(
          Number(req.params.id),
          photos
        );

        if (!result) {
          return res.status(404).json({
            message: "Event not found."
          });
        }

        // Delete the actual image files after the database update.
        removePhotoUrls(result.removedPhotos, uploadDir);

        return res.json({
          message: "Selected photos deleted successfully.",
          removedCount: result.removedPhotos.length,
          remainingPhotos: result.remainingPhotos
        });
      } catch (error) {
        next(error);
      }
    }
  );


  app.patch(
    "/api/admin/events/:id/publish",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        const eventId = Number(req.params.id);

        if (!Number.isInteger(eventId) || eventId <= 0) {
          return res.status(400).json({
            message: "Invalid event ID"
          });
        }

        const published = await db.publishEventNow(eventId);

        if (!published) {
          return res.status(404).json({
            message: "Event not found"
          });
        }

        return res.json({
          message: "Event published successfully"
        });
      } catch (error) {
        next(error);
      }
    }
  );





  // GET ALL ADMIN EVENTS
  app.get(
    "/api/admin/events",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        const timeZone = getTimeZone(req, res);

        if (!timeZone) return;

        const status = req.query.status || "all";
        const includeDeleted = req.query.includeDeleted === "true";

        if (!["all", "published", "waiting"].includes(status)) {
          return res.status(400).json({
            message: "status must be all, published or waiting."
          });
        }

        const events = await db.listAdminEvents({
          now: Date.now(),
          status,
          includeDeleted
        });

        return res.json({
          timeZone,
          status,
          includeDeleted,
          count: events.length,
          events: events.map((event) =>
            formatEvent(event, timeZone)
          )
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // TEMPORARY DELETE
  app.patch(
    "/api/admin/events/:id/soft-delete",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        if (!validId(req.params.id)) {
          return res.status(400).json({
            message: "Invalid event ID."
          });
        }

        const deleted = await db.softDeleteEvent(
          Number(req.params.id)
        );

        if (!deleted) {
          return res.status(404).json({
            message: "Active event not found."
          });
        }

        return res.json({
          message: "Event temporarily deleted successfully."
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // RESTORE EVENT
  app.patch(
    "/api/admin/events/:id/restore",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        if (!validId(req.params.id)) {
          return res.status(400).json({
            message: "Invalid event ID."
          });
        }

        const restored = await db.restoreEvent(
          Number(req.params.id)
        );

        if (!restored) {
          return res.status(404).json({
            message: "Deleted event not found."
          });
        }

        return res.json({
          message: "Event restored successfully."
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // PERMANENT DELETE
  app.delete(
    "/api/admin/events/:id/permanent",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        if (!validId(req.params.id)) {
          return res.status(400).json({
            message: "Invalid event ID."
          });
        }

        const event = await db.findEventById(
          Number(req.params.id)
        );

        if (!event) {
          return res.status(404).json({
            message: "Event not found."
          });
        }

        const deleted = await db.permanentlyDeleteEvent(
          Number(req.params.id)
        );

        if (!deleted) {
          return res.status(404).json({
            message: "Event not found."
          });
        }

        removePhotoUrls(event.photos, uploadDir);

        return res.json({
          message: "Event permanently deleted."
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // =========================================
  // ADMIN CATEGORY APIs
  // =========================================

  // CREATE CATEGORY
  app.post(
    "/api/admin/categories",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        const { name, parentId } = req.body;

        const cleanName =
          typeof name === "string" ? name.trim() : "";

        if (!cleanName || cleanName.length > 80) {
          return res.status(400).json({
            message: "Category name is required and must be at most 80 characters."
          });
        }

        let normalizedParentId = null;

        if (parentId !== undefined && parentId !== null && parentId !== "") {
          if (!validId(parentId)) {
            return res.status(400).json({
              message: "Invalid parentId."
            });
          }

          normalizedParentId = Number(parentId);

          const parent = await db.findCategory(normalizedParentId);

          if (!parent) {
            return res.status(404).json({
              message: "Parent category not found."
            });
          }
        }

        const existing = await db.findCategoryByName(
          cleanName,
          normalizedParentId
        );

        if (existing) {
          return res.status(409).json({
            message: "A category with this name already exists under this parent."
          });
        }

        const category = await db.createCategory(
          cleanName,
          normalizedParentId,
          req.userId
        );

        return res.status(201).json({
          message: "Category created successfully.",
          category
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // LIST CATEGORIES AS TREE
  app.get(
    "/api/admin/categories",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        const categories = await db.listCategories();

        return res.json({
          count: categories.length,
          categories: buildCategoryTree(categories)
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // UPDATE CATEGORY
  app.put(
    "/api/admin/categories/:id",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        if (!validId(req.params.id)) {
          return res.status(400).json({
            message: "Invalid category ID."
          });
        }

        const id = Number(req.params.id);
        const { name, parentId } = req.body;

        const cleanName =
          typeof name === "string" ? name.trim() : "";

        if (!cleanName || cleanName.length > 80) {
          return res.status(400).json({
            message: "Category name is required and must be at most 80 characters."
          });
        }

        const current = await db.findCategory(id);

        if (!current) {
          return res.status(404).json({
            message: "Category not found."
          });
        }

        let normalizedParentId = null;

        if (parentId !== undefined && parentId !== null && parentId !== "") {
          if (!validId(parentId)) {
            return res.status(400).json({
              message: "Invalid parentId."
            });
          }

          normalizedParentId = Number(parentId);
        }

        if (normalizedParentId === id) {
          return res.status(400).json({
            message: "A category cannot be its own parent."
          });
        }

        const allCategories = await db.listCategories();
        const categoryMap = new Map(
          allCategories.map((item) => [item.id, item])
        );

        // Find all descendants to prevent circular category relationships.
        const descendants = new Set();
        let changed = true;

        while (changed) {
          changed = false;

          for (const item of allCategories) {
            if (
              item.parentId !== null &&
              (item.parentId === id || descendants.has(item.parentId)) &&
              !descendants.has(item.id)
            ) {
              descendants.add(item.id);
              changed = true;
            }
          }
        }

        if (
          normalizedParentId !== null &&
          (!categoryMap.has(normalizedParentId) ||
            descendants.has(normalizedParentId))
        ) {
          return res.status(400).json({
            message: "Invalid parent category. Circular nesting is not allowed."
          });
        }

        const duplicate = await db.findCategoryByName(
          cleanName,
          normalizedParentId
        );

        if (duplicate && duplicate.id !== id) {
          return res.status(409).json({
            message: "A category with this name already exists under this parent."
          });
        }

        await db.updateCategory(
          id,
          cleanName,
          normalizedParentId
        );

        return res.json({
          message: "Category updated successfully."
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // DELETE CATEGORY
  app.delete(
    "/api/admin/categories/:id",
    authenticate,
    requireAdmin,
    async (req, res, next) => {
      try {
        if (!validId(req.params.id)) {
          return res.status(400).json({
            message: "Invalid category ID."
          });
        }

        const category = await db.findCategory(
          Number(req.params.id)
        );

        if (!category) {
          return res.status(404).json({
            message: "Category not found."
          });
        }

        await db.deleteCategory(Number(req.params.id));

        return res.json({
          message: "Category deleted successfully. Events using it will retain their category text."
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // -------------------------
  // ERROR HANDLER
  // -------------------------

  app.use((error, req, res, next) => {
    console.error(error);

    if (error instanceof multer.MulterError) {
      const message =
        error.code === "LIMIT_FILE_SIZE"
          ? "Each photo must be 5 MB or smaller."
          : error.code === "LIMIT_FILE_COUNT"
            ? `Maximum ${MAX_PHOTOS} photos are allowed.`
            : error.message;

      return res.status(400).json({ message });
    }

    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        message: "A record with this unique value already exists."
      });
    }

    if (error.status && error.status >= 400 && error.status < 500) {
      return res.status(error.status).json({
        message: error.message
      });
    }

    return res.status(500).json({
      message: "Internal server error."
    });
  });

  return app;
}

module.exports = {
  createApp,
  parsePublishAt,
  formatInTimeZone
};