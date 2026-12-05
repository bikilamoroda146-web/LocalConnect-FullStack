import { Readable, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { parseEnv, EnvValidationError } from '../../src/config/parseEnv.js'
import { configureCloudinary, CloudinaryConfigurationError } from '../../src/config/cloudinary.js'
import { createCloudinaryMediaService, CloudinaryMediaError } from '../../src/services/cloudinary-media.service.js'
import { safeErrorDiagnostics } from '../../src/utils/errorDiagnostics.js'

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
  it('logs allowlisted, redacted upload diagnostics and returns only a safe error', async () => {
    const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('NODE_ENV', 'production')
    const providerError = Object.assign(new Error('Upload failed CLOUDINARY_API_SECRET=s3cr3t-value api_key="APIKEYVALUE" Authorization: Bearer AUTHTOKENVALUE csrf_token=CSRFVALUE password=PASSVALUE https://user:secret@example.test/path'), {
      http_code: 503,
      code: 'E_UPLOAD',
    })
    const client = fakeClient()
    client.uploader.upload_stream.mockImplementation((_options, callback) => new Writable({
      write(_chunk, _encoding, done) { done() },
      final(done) { callback(providerError); done() },
    }))
    const service = createCloudinaryMediaService(parseEnv(cloudinaryEnv), client)

    try {
      await expect(service.uploadVideo(Readable.from(['video-bytes'])))
        .rejects.toMatchObject({ name: 'CloudinaryMediaError', message: 'Cloudinary media operation failed.' })

      const uploadLog = errorOutput.mock.calls.find(([line]) => line.includes('Cloudinary homepage video upload failed'))
      expect(uploadLog).toBeDefined()
      expect(uploadLog[1]).toMatchObject({ name: 'Error', httpStatus: 503, providerCode: 'E_UPLOAD' })
      expect(uploadLog[1].message).toContain('CLOUDINARY_API_SECRET=[REDACTED]')
      expect(uploadLog[1].message.length).toBeLessThanOrEqual(240)
      expect(JSON.stringify(uploadLog)).not.toMatch(/s3cr3t-value|APIKEYVALUE|AUTHTOKENVALUE|CSRFVALUE|PASSVALUE|user:secret|video-bytes/)
      expect(uploadLog[1]).not.toHaveProperty('cloudinary')
    } finally {
      vi.unstubAllEnvs()
      errorOutput.mockRestore()
    }
  })

  it('rejects Cloudinary destination stream errors without an unhandled stream error', async () => {
    const client = fakeClient()
    client.uploader.upload_stream.mockImplementation(() => new Writable({
      write(_chunk, _encoding, done) { done() },
      final(done) { done(Object.assign(new Error('destination failed'), { http_code: 502, code: 'E_STREAM' })) },
    }))
    const service = createCloudinaryMediaService(parseEnv(cloudinaryEnv), client)

    await expect(service.uploadVideo(Readable.from(['video-bytes'])))
      .rejects.toMatchObject({ name: 'CloudinaryMediaError', message: 'Cloudinary media operation failed.' })
  })

  it('does not stringify non-Error rejection objects in diagnostics', () => {
    const diagnostics = safeErrorDiagnostics({ code: 'E_UPLOAD', http_code: '503' })

    expect(diagnostics).toEqual({
      name: 'NonErrorRejection',
      message: 'Non-Error rejection',
      httpStatus: 503,
      providerCode: 'E_UPLOAD',
    })
    expect(diagnostics.message).not.toBe('[object Object]')
  })

  it('redacts complete database URLs from diagnostic messages', () => {
    const schemes = ['postgres://', 'postgresql://', 'mysql://', 'mongodb://', 'mongodb+srv://', 'redis://', 'rediss://']
    schemes.forEach((scheme, index) => {
      const url = `${scheme}u${index}:p${index}@d${index}.test/db${index}?token=s${index}`
      const diagnostics = safeErrorDiagnostics(new Error(`Connection: ${url}`))

      expect(diagnostics.message).toBe('Connection: [DATABASE_URL]')
      expect(diagnostics.message).not.toContain(url)
      expect(diagnostics.message.length).toBeLessThanOrEqual(240)
    })
  })

  it('does not expose sensitive or non-string provider codes', () => {
    for (const error of [
      { code: 'password=super-secret' },
      { providerCode: 'mongodb://user:secret@host/db?token=secret' },
      { code: 'Authorization: Bearer private-token' },
      { code: 'APIKEYVALUE' },
      { providerCode: 'SUPERSECRET123' },
      { code: 'UNKNOWN_PROVIDER_ERROR' },
      { code: { provider: 'cloudinary', code: 'E_UPLOAD' } },
    ]) {
      const diagnostics = safeErrorDiagnostics(error)
      expect(diagnostics.providerCode).toBeNull()
      expect(JSON.stringify(diagnostics)).not.toMatch(/super-secret|user:secret|private-token|cloudinary/)
    }
  })

  it('waits for the Cloudinary callback before resolving an upload', async () => {
    let cloudinaryCallback
    const client = fakeClient()
    client.uploader.upload_stream.mockImplementation((_options, callback) => {
      cloudinaryCallback = callback
      return new Writable({
        write(_chunk, _encoding, done) { done() },
        final(done) { done() },
      })
    })
    const service = createCloudinaryMediaService(parseEnv(cloudinaryEnv), client)
    let settlement = null
    const upload = service.uploadVideo(Readable.from(['video-bytes'])).then(
      (value) => { settlement = { status: 'resolved', value } },
      (error) => { settlement = { status: 'rejected', error } },
    )

    await new Promise((resolve) => setImmediate(resolve))
    expect(settlement).toBeNull()

    cloudinaryCallback(null, {
      secure_url: 'https://res.cloudinary.test/video.mp4',
      public_id: 'localconnect/homepage/video-1',
      resource_type: 'video',
    })

    await upload
    expect(settlement).toEqual({
      status: 'resolved',
      value: {
        secureUrl: 'https://res.cloudinary.test/video.mp4',
        publicId: 'localconnect/homepage/video-1',
        resourceType: 'video',
      },
    })
  })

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
