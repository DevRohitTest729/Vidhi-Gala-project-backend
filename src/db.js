const mysql = require("mysql2/promise");

function parsePhotos(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];

  try {
    return JSON.parse(value);
  } catch {
    return [];
  }
}

function createRepository(pool) {
  return {
    async findUserByUsername(username) {

      const [rows] = await pool.execute(
        `SELECT id, username, password_hash, role
         FROM users
         WHERE username = ?
         LIMIT 1`,
        [username]
      );
      return rows[0] || null;

    },
    async listAllUsers() {
  const [rows] = await pool.execute(
    `SELECT id, username, role, created_at
     FROM users
     ORDER BY created_at DESC`
  );

  return rows.map((row) => ({
    id: Number(row.id),
    username: row.username,
    role: row.role,
    createdAt: Number(row.created_at)
  }));
},

    async setUserSession(userId, sessionId) {
      await pool.execute(
        `UPDATE users
     SET session_id = ?
     WHERE id = ?`,
        [sessionId, userId]
      );
    },

    async getUserSession(userId) {
      const [rows] = await pool.execute(
        `SELECT session_id
     FROM users
     WHERE id = ?
     LIMIT 1`,
        [userId]
      );

      return rows[0]?.session_id || null;
    },


    async createUser(username, passwordHash, createdAt) {
      const [result] = await pool.execute(
        `INSERT INTO users (username, password_hash, created_at)
         VALUES (?, ?, ?)`,
        [username, passwordHash, createdAt]
      );

      return result.insertId;
    },

    async setUserRole(username, role) {
      await pool.execute(
        `UPDATE users SET role = ? WHERE username = ?`,
        [role, username]
      );
    },

    async publishEventNow(eventId) {
  const [result] = await pool.execute(
    `UPDATE events
     SET publish_at = ?
     WHERE id = ?
       AND deleted_at IS NULL`,
    [Date.now(), eventId]
  );

  return result.affectedRows > 0;
},

    async findCategory(id) {
      const [rows] = await pool.execute(
        `SELECT id, name, parent_id
         FROM categories
         WHERE id = ?`,
        [id]
      );

      if (!rows[0]) return null;

      return {
        id: Number(rows[0].id),
        name: rows[0].name,
        parentId:
          rows[0].parent_id === null
            ? null
            : Number(rows[0].parent_id)
      };
    },

    async findCategoryByName(name, parentId) {
      const [rows] = await pool.execute(
        `SELECT id, name, parent_id
         FROM categories
         WHERE name = ?
         AND parent_id <=> ?
         LIMIT 1`,
        [name, parentId]
      );

      return rows[0] || null;
    },

    async createCategory(name, parentId, createdBy) {
      const [result] = await pool.execute(
        `INSERT INTO categories (name, parent_id, created_by)
         VALUES (?, ?, ?)`,
        [name, parentId, createdBy]
      );

      return this.findCategory(result.insertId);
    },

    async listCategories() {
      const [rows] = await pool.execute(
        `SELECT id, name, parent_id
         FROM categories
         ORDER BY name, id`
      );

      return rows.map((row) => ({
        id: Number(row.id),
        name: row.name,
        parentId:
          row.parent_id === null
            ? null
            : Number(row.parent_id)
      }));
    },

    async updateCategory(id, name, parentId) {
      const [result] = await pool.execute(
        `UPDATE categories
         SET name = ?, parent_id = ?
         WHERE id = ?`,
        [name, parentId, id]
      );

      return result.affectedRows > 0;
    },

    async deleteCategory(id) {
      const [children] = await pool.execute(
        `SELECT id FROM categories WHERE parent_id = ? LIMIT 1`,
        [id]
      );

      if (children.length > 0) {
        const error = new Error(
          "Cannot delete a category that has child categories."
        );
        error.status = 409;
        throw error;
      }

      const [result] = await pool.execute(
        `DELETE FROM categories WHERE id = ?`,
        [id]
      );

      return result.affectedRows > 0;
    },

    async insertEvent(event) {
      const [result] = await pool.execute(
        `INSERT INTO events
         (user_id, title, description, category, category_id,
          publish_at, photos, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          event.userId,
          event.title,
          event.description,
          event.category,
          event.categoryId,
          event.publishAt,
          JSON.stringify(event.photos),
          event.createdAt
        ]
      );

      return result.insertId;
    },

    async listPublishedEvents(now) {
      const [rows] = await pool.execute(
        `SELECT e.id, e.user_id, e.title, e.description,
                e.category, e.category_id, e.publish_at,
                e.photos, e.created_at
         FROM events e
         WHERE e.publish_at <= ?
           AND e.deleted_at IS NULL
         ORDER BY e.publish_at DESC`,
        [now]
      );

      return rows.map((row) => ({
        id: Number(row.id),
        userId: Number(row.user_id),
        title: row.title,
        description: row.description,
        category: row.category,
        categoryId:
          row.category_id === null
            ? null
            : Number(row.category_id),
        publishAt: Number(row.publish_at),
        photos: parsePhotos(row.photos),
        createdAt: Number(row.created_at)
      }));
    },

    async listUserEvents(userId) {
      const [rows] = await pool.execute(`
    SELECT
      id,
      title,
      description,
      category,
      category_id,
      publish_at,
      photos,
      created_at
    FROM events
    WHERE user_id = ?
      AND deleted_at IS NULL
    ORDER BY created_at DESC, id DESC
  `, [userId]);

      return rows.map(row => ({
        id: Number(row.id),
        title: row.title,
        description: row.description,
        category: row.category,
        categoryId: row.category_id === null
          ? null
          : Number(row.category_id),
        publishAt: Number(row.publish_at),
        photos: parsePhotos(row.photos),
        createdAt: Number(row.created_at)
      }));
    },

    async listAdminEvents({ now, status, includeDeleted }) {
      let sql = `
        SELECT
          e.id,
          e.user_id,
          u.username,
          e.title,
          e.description,
          e.category,
          e.category_id,
          c.name AS category_name,
          e.publish_at,
          e.photos,
          e.created_at,
          e.deleted_at
        FROM events e
        INNER JOIN users u ON u.id = e.user_id
        LEFT JOIN categories c ON c.id = e.category_id
        WHERE 1 = 1
      `;

      const params = [];

      if (!includeDeleted) {
        sql += ` AND e.deleted_at IS NULL`;
      }

      if (status === "published") {
        sql += ` AND e.publish_at <= ?`;
        params.push(now);
      } else if (status === "waiting") {
        sql += ` AND e.publish_at > ?`;
        params.push(now);
      }

      sql += ` ORDER BY e.created_at DESC`;

      const [rows] = await pool.execute(sql, params);

      return rows.map((row) => ({
        id: Number(row.id),
        user: {
          id: Number(row.user_id),
          username: row.username
        },
        title: row.title,
        description: row.description,
        category: row.category,
        categoryId:
          row.category_id === null
            ? null
            : Number(row.category_id),
        categoryName: row.category_name,
        publishAt: Number(row.publish_at),
        photos: parsePhotos(row.photos),
        createdAt: Number(row.created_at),
        deletedAt:
          row.deleted_at === null
            ? null
            : Number(row.deleted_at),
        status:
          Number(row.publish_at) <= now
            ? "published"
            : "waiting"
      }));
    },



    async removeEventPhotos(id, photoPaths) {
      const connection = await pool.getConnection();

      try {
        await connection.beginTransaction();

        const [rows] = await connection.execute(
          `SELECT photos
       FROM events
       WHERE id = ?
       FOR UPDATE`,
          [id]
        );

        if (!rows[0]) {
          await connection.commit();
          return null;
        }

        const currentPhotos = parsePhotos(rows[0].photos);
        const selectedPhotos = new Set(photoPaths);

        const removedPhotos = currentPhotos.filter(
          (photo) => selectedPhotos.has(photo)
        );

        // Every selected photo must belong to this event.
        if (removedPhotos.length !== selectedPhotos.size) {
          const error = new Error(
            "One or more selected photos do not belong to this event."
          );
          error.status = 400;
          throw error;
        }

        // Keep at least one photo in every event.
        if (currentPhotos.length - removedPhotos.length < 1) {
          const error = new Error(
            "An event must have at least one photo."
          );
          error.status = 400;
          throw error;
        }

        const remainingPhotos = currentPhotos.filter(
          (photo) => !selectedPhotos.has(photo)
        );

        await connection.execute(
          `UPDATE events
       SET photos = ?
       WHERE id = ?`,
          [JSON.stringify(remainingPhotos), id]
        );

        await connection.commit();

        return {
          removedPhotos,
          remainingPhotos
        };
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    },





    async findEvent(id, userId) {
      const [rows] = await pool.execute(
        `SELECT id, photos
         FROM events
         WHERE id = ?
           AND user_id = ?
           AND deleted_at IS NULL`,
        [id, userId]
      );

      if (!rows[0]) return null;

      return {
        id: Number(rows[0].id),
        photos: parsePhotos(rows[0].photos)
      };
    },

    async findEventById(id) {
      const [rows] = await pool.execute(
        `SELECT id, photos, deleted_at
         FROM events
         WHERE id = ?`,
        [id]
      );

      if (!rows[0]) return null;

      return {
        id: Number(rows[0].id),
        photos: parsePhotos(rows[0].photos),
        deletedAt:
          rows[0].deleted_at === null
            ? null
            : Number(rows[0].deleted_at)
      };
    },

    async deleteEvent(id, userId) {
      const [result] = await pool.execute(
        `DELETE FROM events
         WHERE id = ?
           AND user_id = ?
           AND deleted_at IS NULL`,
        [id, userId]
      );

      return result.affectedRows > 0;
    },

    async softDeleteEvent(id) {
      const [result] = await pool.execute(
        `UPDATE events
         SET deleted_at = ?
         WHERE id = ?
           AND deleted_at IS NULL`,
        [Date.now(), id]
      );

      return result.affectedRows > 0;
    },

    async restoreEvent(id) {
      const [result] = await pool.execute(
        `UPDATE events
         SET deleted_at = NULL
         WHERE id = ?
           AND deleted_at IS NOT NULL`,
        [id]
      );

      return result.affectedRows > 0;
    },

    async permanentlyDeleteEvent(id) {
      const [result] = await pool.execute(
        `DELETE FROM events WHERE id = ?`,
        [id]
      );

      return result.affectedRows > 0;
    },

    async close() {
      await pool.end();
    }
  };
}

async function ensureColumn(pool, table, column, definition) {
  const [rows] = await pool.execute(
    `SELECT COLUMN_NAME
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = ?`,
    [table, column]
  );

  if (rows.length === 0) {
    await pool.query(
      `ALTER TABLE \`${table}\`
       ADD COLUMN \`${column}\` ${definition}`
    );
  }
}

async function ensureIndex(pool, table, indexName, createSql) {
  const [rows] = await pool.execute(
    `SELECT INDEX_NAME
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND INDEX_NAME = ?`,
    [table, indexName]
  );

  if (rows.length === 0) {
    await pool.query(createSql);
  }
}

async function createDatabase({
  host,
  port,
  user,
  password,
  database
}) {
  if (!/^[a-zA-Z0-9_]+$/.test(database)) {
    throw new Error("Invalid database name.");
  }

  const connection = await mysql.createConnection({
    host,
    port,
    user,
    password
  });

  await connection.query(
    `CREATE DATABASE IF NOT EXISTS \`${database}\`
     CHARACTER SET utf8mb4
     COLLATE utf8mb4_unicode_ci`
  );

  await connection.end();

  const pool = mysql.createPool({
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    timezone: "Z"
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      username VARCHAR(80) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      created_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY unique_username (username)
    ) ENGINE=InnoDB
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS categories (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      name VARCHAR(80) NOT NULL,
      parent_id BIGINT UNSIGNED NULL,
      created_by BIGINT UNSIGNED NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY categories_parent_idx (parent_id),
      CONSTRAINT categories_parent_fk
        FOREIGN KEY (parent_id)
        REFERENCES categories(id)
        ON DELETE RESTRICT,
      CONSTRAINT categories_user_fk
        FOREIGN KEY (created_by)
        REFERENCES users(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      title VARCHAR(160) NOT NULL,
      description TEXT NOT NULL,
      category VARCHAR(80) NOT NULL,
      category_id BIGINT UNSIGNED NULL,
      publish_at BIGINT NOT NULL,
      photos JSON NOT NULL,
      created_at BIGINT NOT NULL,
      deleted_at BIGINT NULL,
      PRIMARY KEY (id),
      KEY events_user_idx (user_id),
      KEY events_publish_idx (publish_at),
      KEY events_deleted_idx (deleted_at),
      KEY events_category_idx (category_id),
      CONSTRAINT events_user_fk
        FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE,
      CONSTRAINT events_category_fk
        FOREIGN KEY (category_id)
        REFERENCES categories(id)
        ON DELETE SET NULL
    ) ENGINE=InnoDB
  `);

  // Migrate existing databases without dropping their data.

  await ensureColumn(
    pool,
    "users",
    "role",
    "VARCHAR(20) NOT NULL DEFAULT 'user'"
  );

  await ensureColumn(
    pool,
    "users",
    "session_id",
    "CHAR(36) NULL"
  );


  await ensureColumn(
    pool,
    "events",
    "category_id",
    "BIGINT UNSIGNED NULL"
  );

  await ensureColumn(
    pool,
    "events",
    "deleted_at",
    "BIGINT NULL"
  );

  // Duplicate event titles are allowed.
  // Remove the old unique index if it exists.
  try {
    await pool.query(
      `ALTER TABLE events
       DROP INDEX unique_user_event_title`
    );
  } catch (error) {
    if (error.code !== "ER_CANT_DROP_FIELD_OR_KEY") {
      throw error;
    }
  }

  // Ensure the category foreign key exists in older databases.
  const [foreignKeys] = await pool.execute(
    `SELECT CONSTRAINT_NAME
     FROM information_schema.TABLE_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = DATABASE()
       AND TABLE_NAME = 'events'
       AND CONSTRAINT_NAME = 'events_category_fk'`
  );

  if (foreignKeys.length === 0) {
    await pool.query(`
      ALTER TABLE events
      ADD CONSTRAINT events_category_fk
      FOREIGN KEY (category_id)
      REFERENCES categories(id)
      ON DELETE SET NULL
    `);
  }

  await ensureIndex(
    pool,
    "events",
    "events_publish_idx",
    `CREATE INDEX events_publish_idx ON events(publish_at)`
  );

  await ensureIndex(
    pool,
    "events",
    "events_deleted_idx",
    `CREATE INDEX events_deleted_idx ON events(deleted_at)`
  );

  return createRepository(pool);
}

module.exports = {
  createDatabase,
  createRepository
};