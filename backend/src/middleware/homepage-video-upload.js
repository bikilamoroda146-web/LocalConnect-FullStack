import { Transform } from 'node:stream'
import multer from 'multer'
import { AppError } from '../utils/errors.js'
import { ACCEPTED_HOMEPAGE_VIDEO_TYPES, MAX_HOMEPAGE_VIDEO_SIZE_BYTES } from '../services/homepage-appearance.service.js'

const MP4_FTYP_OFFSET = 4
const MP4_FTYP_LENGTH = 4
const WEBM_SIGNATURE = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])
const SIGNATURE_BUFFER_LENGTH = 12
const REQUEST_DRAIN_TIMEOUT_MS = 5_000

export class VideoSignatureError extends Error {
  constructor() {
    super('Only valid MP4 and WebM video files are supported.')
    this.name = 'VideoSignatureError'
    this.code = 'INVALID_VIDEO_SIGNATURE'
  }
}

export function hasVideoSignature(buffer) {
  if (!Buffer.isBuffer(buffer)) return false
  const isWebm = buffer.length >= WEBM_SIGNATURE.length && buffer.subarray(0, WEBM_SIGNATURE.length).equals(WEBM_SIGNATURE)
  const isMp4 = buffer.length >= MP4_FTYP_OFFSET + MP4_FTYP_LENGTH && buffer.subarray(MP4_FTYP_OFFSET, MP4_FTYP_OFFSET + MP4_FTYP_LENGTH).toString('ascii') === 'ftyp'
  return isWebm || isMp4
}

class VideoSignatureTransform extends Transform {
  constructor() {
    super()
    this.buffered = Buffer.alloc(0)
    this.bytesReceived = 0
    this.validated = false
  }

  _transform(chunk, encoding, callback) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)
    this.bytesReceived += data.length

    if (this.validated) {
      this.push(data)
      callback()
      return
    }

    const combined = Buffer.concat([this.buffered, data])

    if (hasVideoSignature(combined)) {
      this.validated = true
      this.push(combined)
      this.buffered = Buffer.alloc(0)
      callback()
      return
    }

    this.buffered = combined.subarray(0, SIGNATURE_BUFFER_LENGTH)

    if (this.buffered.length >= SIGNATURE_BUFFER_LENGTH) {
      callback(new VideoSignatureError())
      return
    }

    callback()
  }

  _flush(callback) {
    callback(this.validated ? undefined : new VideoSignatureError())
  }
}

export function drainRequestAndForwardError(req, res, forwardError, timeoutMs = REQUEST_DRAIN_TIMEOUT_MS) {
  if (req.readableEnded || req.destroyed) {
    forwardError()
    return
  }

  let settled = false
  const finish = (timedOut = false) => {
    if (settled) return
    settled = true
    clearTimeout(timeout)
    req.removeListener('end', onEnd)
    req.removeListener('aborted', onAbort)
    req.removeListener('error', onAbort)
    req.removeListener('close', onClose)
    if (timedOut && !req.readableEnded && !req.destroyed) res.set('Connection', 'close')
    forwardError()
  }
  const onEnd = () => finish()
  const onAbort = () => finish()
  const onClose = () => {
    if (!req.complete && !req.readableEnded) finish()
  }
  const timeout = setTimeout(() => finish(true), timeoutMs)

  req.once('end', onEnd)
  req.once('aborted', onAbort)
  req.once('error', onAbort)
  req.once('close', onClose)
  req.resume()
}

export function cloudinaryStorage(media) {
  const cleanupStarted = new WeakSet()

  const cleanupUploadedAsset = (file) => {
    const publicId = file?.cloudinaryUpload?.publicId
    if (!publicId || cleanupStarted.has(file)) return Promise.resolve()
    cleanupStarted.add(file)
    return (async () => {
      try {
        await media.deleteVideo(publicId)
      } catch {
        // A cleanup failure must never replace the Multer/request error.
      }
    })()
  }

  return {
    _handleFile(req, file, callback) {
      if (!ACCEPTED_HOMEPAGE_VIDEO_TYPES.includes(file.mimetype)) {
        callback(new AppError(400, 'INVALID_VIDEO', 'Only MP4 and WebM videos are supported.'))
        return
      }

      const signatureStream = new VideoSignatureTransform()
      let sizeLimitReached = false
      file.stream.once('limit', () => { sizeLimitReached = true })

      media.uploadVideo(signatureStream)
        .then(async (uploaded) => {
          if (sizeLimitReached || file.stream.truncated) {
            await cleanupUploadedAsset({ cloudinaryUpload: uploaded })
            callback(new AppError(413, 'VIDEO_TOO_LARGE', 'The video must be 50 MB or smaller.'))
            return
          }
          callback(null, {
            cloudinaryUpload: uploaded,
            mimetype: file.mimetype,
            size: signatureStream.bytesReceived,
          })
        })
        .catch((error) => callback(error))

      file.stream.pipe(signatureStream)
    },
    _removeFile(req, file, callback) {
      cleanupUploadedAsset(file).then(() => callback(null))
    },
  }
}

export function parseHomepageVideo(media) {
  if (!media) {
    return (req, res, next) => next(new AppError(503, 'MEDIA_UNAVAILABLE', 'Homepage video publishing is not configured.'))
  }
  const upload = multer({
    storage: cloudinaryStorage(media),
    limits: { fileSize: MAX_HOMEPAGE_VIDEO_SIZE_BYTES },
  })
  return (req, res, next) => upload.single('video')(req, res, (error) => {
    if (!error) return next()
    const forwardError = () => {
      if (error instanceof VideoSignatureError) {
        return next(new AppError(400, 'INVALID_VIDEO', error.message))
      }
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        return next(new AppError(413, 'VIDEO_TOO_LARGE', 'The video must be 50 MB or smaller.'))
      }
      if (error instanceof multer.MulterError) {
        return next(new AppError(400, error.code, 'The video upload request is invalid.'))
      }
      return next(error)
    }

    // Multer stops parsing as soon as a limit/error is reached. Consume any
    // remaining request bytes before responding so clients still uploading a
    // large multipart body receive the intended error response, not ECONNRESET.
    return drainRequestAndForwardError(req, res, forwardError)
  })
}
