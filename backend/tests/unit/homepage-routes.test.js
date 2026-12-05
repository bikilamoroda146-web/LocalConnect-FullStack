import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import request from 'supertest'
import { createApp } from '../../src/app.js'
import { createCsrfToken, createSessionToken } from '../../src/services/auth.service.js'
import { testConfig } from '../helpers/testConfig.js'
import { createRateLimiter } from '../../src/middleware/rateLimit.js'
import { drainRequestAndForwardError } from '../../src/middleware/homepage-video-upload.js'
import { CloudinaryMediaError } from '../../src/services/cloudinary-media.service.js'

const config = testConfig({
  CLOUDINARY_CLOUD_NAME: 'test-cloud',
  CLOUDINARY_API_KEY: 'test-key',
  CLOUDINARY_API_SECRET: 'test-secret',
})
const admin = { id: 'admin-1', name: 'Admin', email: 'admin@example.test', role: 'ADMIN', status: 'ACTIVE', phone: null, area: null, avatarKey: null, providerProfile: null }
const customer = { ...admin, id: 'customer-1', role: 'CUSTOMER' }
const appearance = { id: 'homepage', videoUrl: 'https://res.cloudinary.com/demo/video/upload/shared.mp4', videoPublicId: 'localconnect/homepage/shared' }

function cookiesFor(userId = admin.id) {
  return [`localconnect_session=${createSessionToken(userId, config.authSessionSecret)}`, `localconnect_csrf=${createCsrfToken(config.authSessionSecret)}`]
}

function fakePrisma() {
  return {
    user: { findUnique: async ({ where }) => where.id === customer.id ? customer : admin },
    homepageAppearance: {
      findUnique: async () => ({ videoUrl: appearance.videoUrl, videoPublicId: appearance.videoPublicId }),
      upsert: async () => ({ videoUrl: appearance.videoUrl, videoPublicId: appearance.videoPublicId }),
    },
    $transaction: async (callback) => callback({
      $queryRaw: async () => [],
      homepageAppearance: {
        findUnique: async () => ({ videoUrl: appearance.videoUrl, videoPublicId: appearance.videoPublicId }),
        upsert: async () => ({ videoUrl: appearance.videoUrl, videoPublicId: appearance.videoPublicId }),
      },
    }),
  }
}

function createTestApp(options = {}) {
  return createApp({
    config,
    prisma: fakePrisma(),
    cloudinaryMedia: media,
    homepageVideoRateLimit: createRateLimiter({ windowMs: 60_000, max: 100 }),
    ...options,
  })
}

const media = {
  uploadVideo: async (stream) => {
    expect(Buffer.isBuffer(stream)).toBe(false)
    for await (const chunk of stream) expect(Buffer.isBuffer(chunk)).toBe(true)
    return { secureUrl: appearance.videoUrl, publicId: appearance.videoPublicId, resourceType: 'video' }
  },
  deleteVideo: async () => ({ result: 'ok' }),
}

const validMp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(8)])
const validWebm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(8)])
const oversizedVideoStream = () => Readable.from((async function* generateOversizedVideo() {
  const chunk = Buffer.alloc(64 * 1024)
  let remaining = 50 * 1024 * 1024 + 1
  let firstChunk = true
  while (remaining > 0) {
    const length = Math.min(chunk.length, remaining)
    if (firstChunk) {
      const signature = Buffer.concat([validMp4, chunk.subarray(0, length - validMp4.length)])
      firstChunk = false
      remaining -= signature.length
      yield signature
    } else {
      remaining -= length
      yield chunk.subarray(0, length)
    }
  }
})())

afterEach(() => vi.useRealTimers())

describe('homepage appearance routes', () => {
  it('forwards the original error after a bounded drain timeout and closes the connection', () => {
    vi.useFakeTimers()
    const req = Object.assign(new EventEmitter(), { readableEnded: false, destroyed: false, complete: false, resume: vi.fn() })
    const res = { set: vi.fn() }
    const forwardError = vi.fn()

    drainRequestAndForwardError(req, res, forwardError, 25)
    vi.advanceTimersByTime(25)

    expect(forwardError).toHaveBeenCalledTimes(1)
    expect(res.set).toHaveBeenCalledWith('Connection', 'close')
    expect(req.resume).toHaveBeenCalledOnce()
  })

  it('stops waiting and forwards the error when the upload request is aborted', () => {
    vi.useFakeTimers()
    const req = Object.assign(new EventEmitter(), { readableEnded: false, destroyed: false, complete: false, resume: vi.fn() })
    const forwardError = vi.fn()

    drainRequestAndForwardError(req, { set: vi.fn() }, forwardError, 25)
    req.emit('aborted')
    vi.advanceTimersByTime(25)

    expect(forwardError).toHaveBeenCalledOnce()
  })

  it('expires rate-limit windows and removes expired keys before handling the next request', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-05T00:00:00Z'))
    const limiter = createRateLimiter({ windowMs: 1000, max: 1, keyGenerator: (req) => req.key })
    const response = { set: vi.fn() }
    const next = vi.fn()
    const run = (key) => limiter({ key }, response, next)

    run('first')
    run('first')
    expect(next.mock.calls[1][0]).toMatchObject({ status: 429, code: 'RATE_LIMITED' })

    vi.advanceTimersByTime(1001)
    next.mockClear()
    run('second')
    expect(next).toHaveBeenCalledWith()
    expect(limiter.getTrackedKeyCount()).toBe(1)
  })
  it('returns the same published video to independent public clients', async () => {
    const app = createTestApp()
    const [first, second] = await Promise.all([
      request(app).get('/api/v1/homepage/appearance'),
      request(app).get('/api/v1/homepage/appearance'),
    ])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(first.body).toEqual(second.body)
    expect(first.body.data).toEqual({ videoUrl: appearance.videoUrl, videoPublicId: appearance.videoPublicId })
    expect(first.headers['cache-control']).toBe('no-store')
  })

  it('requires an administrator and CSRF token for video publishing', async () => {
    const app = createTestApp()
    expect((await request(app).post('/api/v1/admin/homepage/video')).status).toBe(401)
    expect((await request(app).post('/api/v1/admin/homepage/video').set('Cookie', cookiesFor(customer.id))).status).toBe(403)
    expect((await request(app).post('/api/v1/admin/homepage/video').set('Cookie', cookiesFor())).status).toBe(403)
  })

  it('accepts a valid video upload for an administrator', async () => {
    const app = createTestApp()
    const cookies = cookiesFor()
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const response = await request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', validMp4, { filename: 'hero.mp4', contentType: 'video/mp4' })

    expect(response.status).toBe(200)
    expect(response.body.data).toEqual({ videoUrl: appearance.videoUrl, videoPublicId: appearance.videoPublicId })
  })

  it('returns a safe 502 when Multer forwards a Cloudinary upload failure', async () => {
    const app = createTestApp({
      cloudinaryMedia: {
        ...media,
        uploadVideo: async () => { throw new CloudinaryMediaError('Provider detail must stay private: provider-secret-token', 'upload') },
      },
    })
    const cookies = cookiesFor()
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const response = await request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', validMp4, { filename: 'hero.mp4', contentType: 'video/mp4' })

    expect(response.status).toBe(502)
    expect(response.body).toEqual({
      error: { code: 'MEDIA_UPLOAD_FAILED', message: 'The homepage video could not be published.' },
    })
    expect(JSON.stringify(response.body)).not.toContain('provider-secret-token')
  })

  it('removes a Cloudinary upload through Multer when a later file violates single-file upload rules', async () => {
    const deleteVideo = vi.fn(async () => ({ result: 'ok' }))
    const app = createTestApp({ cloudinaryMedia: { ...media, deleteVideo } })
    const cookies = cookiesFor()
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const response = await request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', validMp4, { filename: 'hero.mp4', contentType: 'video/mp4' })
      .attach('video', validMp4, { filename: 'extra.mp4', contentType: 'video/mp4' })

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('LIMIT_UNEXPECTED_FILE')
    expect(deleteVideo).toHaveBeenCalledWith(appearance.videoPublicId)
  })

  it('preserves the original Multer request error when Cloudinary cleanup fails', async () => {
    const deleteVideo = vi.fn(async () => { throw new Error('cleanup failed') })
    const app = createTestApp({ cloudinaryMedia: { ...media, deleteVideo } })
    const cookies = cookiesFor()
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const response = await request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', validMp4, { filename: 'hero.mp4', contentType: 'video/mp4' })
      .attach('video', validMp4, { filename: 'extra.mp4', contentType: 'video/mp4' })

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('LIMIT_UNEXPECTED_FILE')
    expect(deleteVideo).toHaveBeenCalledWith(appearance.videoPublicId)
  })

  it('rejects invalid video types', async () => {
    const app = createTestApp()
    const cookies = cookiesFor()
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const response = await request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', Buffer.from('not-video'), { filename: 'hero.txt', contentType: 'text/plain' })

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_VIDEO')
  })

  it('rejects a MIME-matching file with an invalid signature', async () => {
    const app = createTestApp()
    const cookies = cookiesFor()
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const response = await request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', Buffer.from('not-an-mp4'), { filename: 'hero.mp4', contentType: 'video/mp4' })

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_VIDEO')
  })

  it('accepts WebM signatures and rate-limits the authenticated upload endpoint', async () => {
    const app = createApp({
      config,
      prisma: fakePrisma(),
      cloudinaryMedia: media,
      homepageVideoRateLimit: createRateLimiter({ windowMs: 60_000, max: 1, keyGenerator: (req) => req.auth.user.id }),
    })
    const cookies = cookiesFor('rate-limit-admin')
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const upload = () => request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', validWebm, { filename: 'hero.webm', contentType: 'video/webm' })

    expect((await upload()).status).toBe(200)
    const limited = await upload()
    expect(limited.status).toBe(429)
    expect(limited.headers['retry-after']).toBeDefined()
  })

  it('rejects uploads over the 50 MB limit before publication', async () => {
    const app = createTestApp()
    const cookies = cookiesFor('size-limit-admin')
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const response = await request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', oversizedVideoStream(), { filename: 'hero.mp4', contentType: 'video/mp4' })

    expect(response.status).toBe(413)
    expect(response.body.error.code).toBe('VIDEO_TOO_LARGE')
  })

  it('preserves every video byte when streaming to Cloudinary', async () => {
    const uploadedChunks = []
    const testMedia = {
      ...media,
      uploadVideo: async (stream) => {
        for await (const chunk of stream) {
          uploadedChunks.push(chunk)
        }
        return {
          secureUrl: appearance.videoUrl,
          publicId: appearance.videoPublicId,
          resourceType: 'video',
        }
      },
    }

    const app = createTestApp({ cloudinaryMedia: testMedia })
    const cookies = cookiesFor()
    const csrf = cookies[1].slice('localconnect_csrf='.length)
    const originalVideo = Buffer.concat([
      validMp4,
      Buffer.alloc(64 * 1024, 0x5a),
    ])

    const response = await request(app)
      .post('/api/v1/admin/homepage/video')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .attach('video', originalVideo, {
        filename: 'hero.mp4',
        contentType: 'video/mp4',
      })

    expect(response.status).toBe(200)
    expect(Buffer.concat(uploadedChunks)).toEqual(originalVideo)
  })
})
