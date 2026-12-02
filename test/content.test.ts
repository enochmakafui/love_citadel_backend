import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditAction, StaffRole } from '../src/generated/prisma/enums.js';
import {
  createSignedInStaff,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
} from './helpers.js';

const database = createTestDatabase();
const NOW = new Date('2026-11-30T12:00:00Z');
const DRIVE_FILE_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz';

const idSchema = z.object({ id: z.uuid() });
const titledListSchema = z.array(z.object({ title: z.string() }));

const youthCamp = {
  title: 'Youth Camp',
  description: 'Three days of worship and the Word.',
  category: 'Youth',
  startDate: '2026-12-18',
  endDate: '2026-12-20',
  startTime: '09:00',
  endTime: '17:00',
  venue: 'Church auditorium',
  imageUrl: null,
  isPublished: false,
};

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('events', () => {
  it('keeps a draft off the public website until it is published', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { currentTime: () => NOW });

    const created = await request(app)
      .post('/api/events')
      .set('Authorization', authorization)
      .send(youthCamp);
    expect(created.status).toBe(201);
    const { id } = idSchema.parse(created.body);
    const whileDraft = await request(app).get('/api/public/events?when=upcoming');
    expect(titledListSchema.parse(whileDraft.body)).toEqual([]);

    const published = await request(app)
      .put(`/api/events/${id}`)
      .set('Authorization', authorization)
      .send({ ...youthCamp, isPublished: true });
    expect(published.status).toBe(200);
    const afterPublishing = await request(app).get('/api/public/events?when=upcoming');
    expect(titledListSchema.parse(afterPublishing.body).map((event) => event.title)).toEqual([
      'Youth Camp',
    ]);
    const auditActions = await database.auditLogEntry.findMany({
      where: { entityId: id },
      select: { action: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(auditActions.map((entry) => entry.action)).toEqual([
      AuditAction.EVENT_CREATED,
      AuditAction.EVENT_UPDATED,
    ]);
  });

  it('saves a flyer by its Drive link, in the form the website can show', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/events')
      .set('Authorization', authorization)
      .send({ ...youthCamp, imageUrl: `https://drive.google.com/open?id=${DRIVE_FILE_ID}` });

    expect(response.status).toBe(201);
    expect(z.object({ imageUrl: z.string() }).parse(response.body).imageUrl).toBe(
      `https://lh3.googleusercontent.com/d/${DRIVE_FILE_ID}`,
    );
  });

  it('refuses an end date before the start and a picture from another site', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const app = await startTestApp(database);

    const backwards = await request(app)
      .post('/api/events')
      .set('Authorization', authorization)
      .send({ ...youthCamp, endDate: '2026-12-01' });
    const foreignImage = await request(app)
      .post('/api/events')
      .set('Authorization', authorization)
      .send({ ...youthCamp, imageUrl: 'https://evil.example.com/flyer.jpg' });

    expect(backwards.status).toBe(400);
    expect(foreignImage.status).toBe(400);
  });

  it('is managed by the Pastor and Secretary only', async () => {
    const mediaHead = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const leader = await createSignedInStaff(database, { role: StaffRole.DEPARTMENT_LEADER });
    const app = await startTestApp(database);

    for (const { authorization } of [mediaHead, leader]) {
      const response = await request(app)
        .post('/api/events')
        .set('Authorization', authorization)
        .send(youthCamp);
      expect(response.status).toBe(403);
    }
  });
});

describe('announcements', () => {
  const notice = {
    title: 'Harvest thanksgiving',
    content: 'Bring your harvest offering next Sunday.',
    imageUrl: null,
    isPublic: true,
    isPublished: true,
  };

  it('stamps the publish time once and keeps it when edited', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    // Real time, because the test session was signed at real time.
    let now = new Date();
    const app = await startTestApp(database, { currentTime: () => now });
    const publishedAtSchema = z.object({ id: z.uuid(), publishedAt: z.string() });

    const created = publishedAtSchema.parse(
      (
        await request(app)
          .post('/api/announcements')
          .set('Authorization', authorization)
          .send(notice)
      ).body,
    );
    now = new Date(now.getTime() + 60 * 60 * 1000);
    const edited = await request(app)
      .put(`/api/announcements/${created.id}`)
      .set('Authorization', authorization)
      .send({ ...notice, content: 'Bring your harvest offering on Sunday 6 December.' });

    expect(edited.status).toBe(200);
    expect(publishedAtSchema.parse(edited.body).publishedAt).toBe(created.publishedAt);
  });

  it('never shows an internal announcement on the website', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const app = await startTestApp(database, { currentTime: () => NOW });

    await request(app)
      .post('/api/announcements')
      .set('Authorization', authorization)
      .send({ ...notice, title: 'Ushers meeting', isPublic: false });
    await request(app).post('/api/announcements').set('Authorization', authorization).send(notice);

    const publicList = await request(app).get('/api/public/announcements');
    expect(titledListSchema.parse(publicList.body).map((item) => item.title)).toEqual([
      'Harvest thanksgiving',
    ]);
  });

  it('cannot be published by a Department Leader or the Media Head', async () => {
    const mediaHead = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const leader = await createSignedInStaff(database, { role: StaffRole.DEPARTMENT_LEADER });
    const app = await startTestApp(database);

    for (const { authorization } of [mediaHead, leader]) {
      const response = await request(app)
        .post('/api/announcements')
        .set('Authorization', authorization)
        .send(notice);
      expect(response.status).toBe(403);
    }
  });
});

describe('sermons', () => {
  const sermon = {
    title: 'Living in the fear of God',
    preacher: 'Senior Pastor',
    preachedOn: '2026-11-29',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    isLivestream: false,
    isPublished: true,
  };

  it('takes YouTube and Facebook links and works out the platform', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const youtube = await request(app)
      .post('/api/sermons')
      .set('Authorization', authorization)
      .send(sermon);
    const facebook = await request(app)
      .post('/api/sermons')
      .set('Authorization', authorization)
      .send({ ...sermon, url: 'https://www.facebook.com/thelovecitadel/videos/123' });
    const elsewhere = await request(app)
      .post('/api/sermons')
      .set('Authorization', authorization)
      .send({ ...sermon, url: 'https://example.com/sermon.mp4' });

    const platformSchema = z.object({ platform: z.string() });
    expect(platformSchema.parse(youtube.body).platform).toBe('YOUTUBE');
    expect(platformSchema.parse(facebook.body).platform).toBe('FACEBOOK');
    expect(elsewhere.status).toBe(400);
    expect(readErrorResponse(elsewhere.body).code).toBe('validation_failed');
  });
});

describe('gallery', () => {
  it('lets the Media Head add a photo by its Drive link and shows only published ones publicly', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const app = await startTestApp(database);
    const photo = {
      imageUrl: `https://drive.google.com/file/d/${DRIVE_FILE_ID}/view?usp=sharing`,
      caption: 'Sunday worship',
      album: 'Sunday',
      isPublished: false,
    };

    const draft = await request(app)
      .post('/api/gallery')
      .set('Authorization', authorization)
      .send(photo);
    expect(draft.status).toBe(201);
    expect(
      z.object({ imageUrl: z.string(), thumbnailUrl: z.string() }).parse(draft.body),
    ).toMatchObject({
      imageUrl: `https://lh3.googleusercontent.com/d/${DRIVE_FILE_ID}`,
      thumbnailUrl: `https://drive.google.com/thumbnail?id=${DRIVE_FILE_ID}&sz=w400`,
    });
    const { id } = idSchema.parse(draft.body);
    const publicWhileDraft = await request(app).get('/api/public/gallery');
    expect(z.array(z.unknown()).parse(publicWhileDraft.body)).toHaveLength(0);

    await request(app)
      .put(`/api/gallery/${id}`)
      .set('Authorization', authorization)
      .send({ caption: 'Sunday worship', album: 'Sunday', isPublished: true });
    const publicAfter = await request(app).get('/api/public/gallery');
    expect(z.array(z.object({ imageUrl: z.string() })).parse(publicAfter.body)[0]?.imageUrl).toBe(
      `https://lh3.googleusercontent.com/d/${DRIVE_FILE_ID}`,
    );

    const deleted = await request(app)
      .delete(`/api/gallery/${id}`)
      .set('Authorization', authorization);
    expect(deleted.status).toBe(204);
  });

  it('refuses a photo that is not a link to a Drive file', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const app = await startTestApp(database);
    const photo = { caption: null, album: null, isPublished: false };

    const otherSite = await request(app)
      .post('/api/gallery')
      .set('Authorization', authorization)
      .send({ ...photo, imageUrl: 'https://evil.example.com/photo.jpg' });
    const folder = await request(app)
      .post('/api/gallery')
      .set('Authorization', authorization)
      .send({ ...photo, imageUrl: 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMn' });
    const missing = await request(app)
      .post('/api/gallery')
      .set('Authorization', authorization)
      .send({ ...photo, imageUrl: null });

    expect(otherSite.status).toBe(400);
    expect(readErrorResponse(otherSite.body).message).toContain(
      'Paste the Google Drive share link of the picture.',
    );
    expect(folder.status).toBe(400);
    expect(readErrorResponse(folder.body).message).toContain('That is a folder link.');
    expect(missing.status).toBe(400);
  });

  it('is not open to the Secretary', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app).get('/api/gallery').set('Authorization', authorization);

    expect(response.status).toBe(403);
  });
});
