const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const request = require('supertest');
const { createApp } = require('../src/app');

const JWT_SECRET = 'test-secret-with-at-least-32-characters';

function createTestApi() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-api-'));
  const users = [{
    id: 1,
    username: 'testuser',
    password_hash: bcrypt.hashSync('long-test-password', 4),
    role: 'user'
  }, {
    id: 2,
    username: 'admin',
    password_hash: bcrypt.hashSync('admin-test-password', 4),
    role: 'admin'
  }];
  const events = [];
  const categories = [];
  let nextEventId = 1;
  let nextCategoryId = 1;
  const db = {
    async findUserByUsername(username) {
      return users.find(user => user.username === username) || null;
    },
    async insertEvent(event) {
      const id = nextEventId++;
      events.push({
        ...event,
        id,
        publish_at: event.publishAt,
        created_at: event.createdAt,
        deleted_at: null
      });
      return id;
    },
    async findCategory(id) {
      return categories.find(category => category.id === id) || null;
    },
    async findCategoryByName(name, parentId) {
      return categories.find(category =>
        category.name.toLowerCase() === name.toLowerCase() && category.parentId === parentId
      ) || null;
    },
    async createCategory(name, parentId, createdBy) {
      const category = { id: nextCategoryId++, name, parentId, createdBy };
      categories.push(category);
      return category.id;
    },
    async listCategories() {
      return categories.map(category => ({ ...category }));
    },
    async listPublishedEvents(now) {
      return events.filter(event => event.deleted_at === null && event.publish_at <= now)
        .sort((a, b) => b.publish_at - a.publish_at || b.id - a.id)
        .map(event => ({ ...event }));
    },
    async listAdminEvents({ now, status, includeDeleted }) {
      return events.filter(event => (includeDeleted || event.deleted_at === null) &&
        (status === undefined ||
          (status === 'published' && event.publish_at <= now) ||
          (status === 'waiting' && event.publish_at > now)))
        .map(event => ({
          ...event,
          categoryInfo: categories.find(category => category.id === event.categoryId) || null,
          user: {
            id: event.userId,
            username: users.find(user => user.id === event.userId).username
          }
        }));
    },
    async findEvent(id, userId) {
      const event = events.find(item =>
        item.id === id && item.userId === userId && item.deleted_at === null
      );
      return event ? { photos: event.photos } : null;
    },
    async deleteEvent(id, userId) {
      const index = events.findIndex(item => item.id === id && item.userId === userId);
      if (index >= 0) {
        events.splice(index, 1);
      }
    },
    async findEventById(id) {
      const event = events.find(item => item.id === id);
      return event ? { photos: event.photos, deleted_at: event.deleted_at } : null;
    },
    async softDeleteEvent(id) {
      const event = events.find(item => item.id === id);
      if (event && event.deleted_at === null) {
        event.deleted_at = Date.now();
      }
    },
    async restoreEvent(id) {
      const event = events.find(item => item.id === id);
      if (event) {
        event.deleted_at = null;
      }
    },
    async permanentlyDeleteEvent(id) {
      const index = events.findIndex(item => item.id === id);
      if (index >= 0) {
        events.splice(index, 1);
      }
    }
  };
  const app = createApp({ db, jwtSecret: JWT_SECRET, uploadDir: tempDir });
  return {
    app,
    events,
    cleanup() {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  };
}

async function login(app, username = 'testuser', password = 'long-test-password') {
  const response = await request(app)
    .post('/api/auth/login')
    .send({ username, password });
  assert.equal(response.status, 200);
  return response.body.token;
}

test('login returns a bearer token and rejects invalid credentials', async t => {
  const api = createTestApi();
  t.after(() => api.cleanup());

  const valid = await request(api.app)
    .post('/api/auth/login')
    .send({ username: 'testuser', password: 'long-test-password' });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.tokenType, 'Bearer');

  const invalid = await request(api.app)
    .post('/api/auth/login')
    .send({ username: 'testuser', password: 'wrong-password' });
  assert.equal(invalid.status, 401);
});

test('events remain hidden until publishAt and list times are localized', async t => {
  const api = createTestApi();
  t.after(() => api.cleanup());
  const token = await login(api.app);

  const future = await request(api.app)
    .post('/api/events')
    .set('Authorization', `Bearer ${token}`)
    .field('title', 'Future event')
    .field('description', 'Not published yet')
    .field('category', 'Demo')
    .field('publishAt', '2999-01-01T10:00:00+05:30')
    .attach('photos', Buffer.from('fake image'), { filename: 'photo.png', contentType: 'image/png' });
  assert.equal(future.status, 201);

  const past = await request(api.app)
    .post('/api/events')
    .set('Authorization', `Bearer ${token}`)
    .field('title', 'Published event')
    .field('description', 'Visible now')
    .field('category', 'Demo')
    .field('publishAt', '2000-01-01T10:00:00Z')
    .attach('photos', Buffer.from('fake image'), { filename: 'photo.png', contentType: 'image/png' });
  assert.equal(past.status, 201);

  const list = await request(api.app).get('/api/events?timezone=Asia%2FKolkata');
  assert.equal(list.status, 200);
  assert.equal(list.body.events.length, 1);
  assert.equal(list.body.events[0].title, 'Published event');
  assert.equal(list.body.events[0].timeZone, 'Asia/Kolkata');
  assert.match(list.body.events[0].publishAtLocal, /3:30:00 PM/);
});

test('event creation requires authentication and deletion is owner-protected', async t => {
  const api = createTestApi();
  t.after(() => api.cleanup());

  const unauthorized = await request(api.app).post('/api/events');
  assert.equal(unauthorized.status, 401);

  const token = await login(api.app);
  const created = await request(api.app)
    .post('/api/events')
    .set('Authorization', `Bearer ${token}`)
    .field('title', 'Delete me')
    .field('description', 'Temporary event')
    .field('category', 'Demo')
    .field('publishAt', '2000-01-01T10:00:00Z')
    .attach('photos', Buffer.from('fake image'), { filename: 'photo.png', contentType: 'image/png' });
  assert.equal(created.status, 201);

  const deleted = await request(api.app)
    .delete(`/api/events/${created.body.id}`)
    .set('Authorization', `Bearer ${token}`);
  assert.equal(deleted.status, 204);
  assert.equal(api.events.length, 0);
});

test('rejects invalid timezone and publishAt without an explicit timezone', async t => {
  const api = createTestApi();
  t.after(() => api.cleanup());
  const token = await login(api.app);

  const invalidTime = await request(api.app)
    .post('/api/events')
    .set('Authorization', `Bearer ${token}`)
    .field('title', 'Bad time')
    .field('description', 'Missing offset')
    .field('category', 'Demo')
    .field('publishAt', '2030-01-01T10:00:00')
    .attach('photos', Buffer.from('fake image'), { filename: 'photo.png', contentType: 'image/png' });
  assert.equal(invalidTime.status, 400);

  const invalidDate = await request(api.app)
    .post('/api/events')
    .set('Authorization', `Bearer ${token}`)
    .field('title', 'Invalid calendar date')
    .field('description', 'February has no 30th day')
    .field('category', 'Demo')
    .field('publishAt', '2030-02-30T10:00:00Z')
    .attach('photos', Buffer.from('fake image'), { filename: 'photo.png', contentType: 'image/png' });
  assert.equal(invalidDate.status, 400);

  const invalidZone = await request(api.app).get('/api/events?timezone=Not_A_Timezone');
  assert.equal(invalidZone.status, 400);
});

test('admin can filter events, view owner/media data, and manage temporary deletion', async t => {
  const api = createTestApi();
  t.after(() => api.cleanup());

  const userToken = await login(api.app);
  const adminToken = await login(api.app, 'admin', 'admin-test-password');

  const forbidden = await request(api.app)
    .get('/api/admin/events')
    .set('Authorization', `Bearer ${userToken}`);
  assert.equal(forbidden.status, 403);

  const parent = await request(api.app)
    .post('/api/admin/categories')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Arts' });
  assert.equal(parent.status, 201);

  const child = await request(api.app)
    .post('/api/admin/categories')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Music', parentId: parent.body.id });
  assert.equal(child.status, 201);

  const tree = await request(api.app)
    .get('/api/admin/categories')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(tree.status, 200);
  assert.equal(tree.body.categories[0].children[0].name, 'Music');

  const duplicate = await request(api.app)
    .post('/api/admin/categories')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Music', parentId: parent.body.id });
  assert.equal(duplicate.status, 409);

  const published = await request(api.app)
    .post('/api/events')
    .set('Authorization', `Bearer ${userToken}`)
    .field('title', 'Admin published event')
    .field('description', 'Visible to admin')
    .field('categoryId', String(child.body.id))
    .field('publishAt', '2000-01-01T10:00:00Z')
    .attach('photos', Buffer.from('published image'), { filename: 'published.png', contentType: 'image/png' });
  assert.equal(published.status, 201);

  const waiting = await request(api.app)
    .post('/api/events')
    .set('Authorization', `Bearer ${userToken}`)
    .field('title', 'Admin waiting event')
    .field('description', 'Scheduled for later')
    .field('categoryId', String(child.body.id))
    .field('publishAt', '2999-01-01T10:00:00+05:30')
    .attach('photos', Buffer.from('waiting image'), { filename: 'waiting.png', contentType: 'image/png' });
  assert.equal(waiting.status, 201);

  const publishedList = await request(api.app)
    .get('/api/admin/events?status=published&timezone=Asia%2FKolkata')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(publishedList.status, 200);
  assert.equal(publishedList.body.events.length, 1);
  assert.equal(publishedList.body.events[0].publishStatus, 'published');
  assert.equal(publishedList.body.events[0].user.username, 'testuser');
  assert.equal(publishedList.body.events[0].media.photos.length, 1);
  assert.equal(publishedList.body.events[0].category.name, 'Music');
  assert.equal(publishedList.body.events[0].timeZone, 'Asia/Kolkata');

  const waitingList = await request(api.app)
    .get('/api/admin/events?status=not-published')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(waitingList.status, 200);
  assert.equal(waitingList.body.events.length, 1);
  assert.equal(waitingList.body.events[0].publishStatus, 'waiting');

  const invalidFilter = await request(api.app)
    .get('/api/admin/events?status=unknown')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(invalidFilter.status, 400);

  const softDeleted = await request(api.app)
    .delete(`/api/admin/events/${published.body.id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ mode: 'temporary' });
  assert.equal(softDeleted.status, 200);

  const hiddenFromPublic = await request(api.app).get('/api/events');
  assert.equal(hiddenFromPublic.body.events.length, 0);

  const deletedList = await request(api.app)
    .get('/api/admin/events?status=published&includeDeleted=true')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(deletedList.body.events[0].deletedAt !== null, true);

  const restored = await request(api.app)
    .post(`/api/admin/events/${published.body.id}/restore`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(restored.status, 200);
  assert.equal((await request(api.app).get('/api/events')).body.events.length, 1);

  const permanentWithoutConfirmation = await request(api.app)
    .delete(`/api/admin/events/${published.body.id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ mode: 'permanent' });
  assert.equal(permanentWithoutConfirmation.status, 400);

  const permanent = await request(api.app)
    .delete(`/api/admin/events/${published.body.id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ mode: 'permanent', confirmation: 'PERMANENTLY_DELETE' });
  assert.equal(permanent.status, 204);
  assert.equal((await request(api.app).get('/api/events')).body.events.length, 0);
});
