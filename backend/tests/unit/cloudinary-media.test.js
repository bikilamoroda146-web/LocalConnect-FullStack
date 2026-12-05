import { Readable, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { parseEnv, EnvValidationError } from '../../src/config/parseEnv.js'
import { configureCloudinary, CloudinaryConfigurationError } from '../../src/config/cloudinary.js'
import { createCloudinaryMediaService, CloudinaryMediaError } from '../../src/services/cloudinary-media.service.js'

const baseEnv = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/localconnect_dev',
  AUTH_SESSION_SECRET: 'test-only-secret-that-is-at-least-32-characters',
}

const cloudinaryEnv = {
  ...baseEnv,
  CLOUDINARY_CLOUD_NAME: 'test-cloud',
  CLOUDINARY_API_KEY: 'test-key',
  CLOUDINARY_API_SECRET: 'test-secret',
}

function fakeClient({ uploadResult, destroyResult = { result: 'ok' } } = {}) {
  return {
    config: vi.fn(),
    uploader: {
      upload_stream: vi.fn((_options, callback) => {
        return new Writable({
          write(_chunk, _encoding, done) { done() },
          final(done) { callback(null, uploadResult); done() },
        })
      }),
      destroy: vi.fn(async () => destroyResult),
    },
  }
}

describe('Cloudinary configuration', () => {
  it('returns server-only Cloudinary settings when all credentials are present', () => {
    const config = parseEnv(cloudinaryEnv)

    expect(config.cloudinary).toMatchObject({ cloudName: 'test-cloud', apiKey: 'test-key', videoFolder: 'localconnect/homepage' })
    expect(config.cloudinary.apiSecret).toBe('test-secret')
  })

  it('rejects partial Cloudinary credentials', () => {
    expect(() => parseEnv({ ...baseEnv, CLOUDINARY_CLOUD_NAME: 'test-cloud' }))
      .toThrow(EnvValidationError)
  })

  it('does not configure the SDK without complete credentials', () => {
    const client = fakeClient()
    expect(() => configureCloudinary(parseEnv(baseEnv), client)).toThrow(CloudinaryConfigurationError)
    expect(client.config).not.toHaveBeenCalled()
  })
})

describe('Cloudinary media service', () => {
  it('uploads a video stream with video-only Cloudinary options', async () => {
    const client = fakeClient({
      uploadResult: { secure_url: 'https://res.cloudinary.test/video.mp4', public_id: 'localconnect/homepage/video-1', resource_type: 'video' },
    })
    const service = createCloudinaryMediaService(parseEnv(cloudinaryEnv), client)

    await expect(service.uploadVideo(Readable.from(['video-bytes']))).resolves.toEqual({
      secureUrl: 'https://res.cloudinary.test/video.mp4',
      publicId: 'localconnect/homepage/video-1',
      resourceType: 'video',
    })
    expect(client.config).toHaveBeenCalledWith(expect.objectContaining({ secure: true }))
    expect(client.uploader.upload_stream).toHaveBeenCalledWith(expect.objectContaining({ resource_type: 'video', folder: 'localconnect/homepage', overwrite: false }), expect.any(Function))
  })

  it('converts SDK upload failures to safe errors', async () => {
    const client = fakeClient()
    client.uploader.upload_stream.mockImplementation((_options, callback) => {
      return new Writable({
        write(_chunk, _encoding, done) { done() },
        final(done) { callback(new Error('secret provider response')); done() },
      })
    })
    const service = createCloudinaryMediaService(parseEnv(cloudinaryEnv), client)

    const error = await service.uploadVideo(Readable.from(['video-bytes'])).catch((value) => value)
    expect(error).toBeInstanceOf(CloudinaryMediaError)
    expect(error.message).not.toContain('secret provider response')
  })

  it('deletes only video uploads and accepts an already-absent asset', async () => {
    const client = fakeClient({ destroyResult: { result: 'not found' } })
    const service = createCloudinaryMediaService(parseEnv(cloudinaryEnv), client)

    await expect(service.deleteVideo('localconnect/homepage/video-1')).resolves.toEqual({ publicId: 'localconnect/homepage/video-1', result: 'not found' })
    expect(client.uploader.destroy).toHaveBeenCalledWith('localconnect/homepage/video-1', { resource_type: 'video', type: 'upload', invalidate: true })
  })

  it('rejects invalid public IDs without calling Cloudinary', async () => {
    const client = fakeClient()
    const service = createCloudinaryMediaService(parseEnv(cloudinaryEnv), client)

    await expect(service.deleteVideo('')).rejects.toBeInstanceOf(CloudinaryMediaError)
    expect(client.uploader.destroy).not.toHaveBeenCalled()
  })
})
