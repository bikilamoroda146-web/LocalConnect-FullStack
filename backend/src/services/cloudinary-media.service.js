import { configureCloudinary } from '../config/cloudinary.js'
import { safeErrorDiagnostics } from '../utils/errorDiagnostics.js'
import { logger } from '../utils/logger.js'

export class CloudinaryMediaError extends Error {
  constructor(message = 'Cloudinary media operation failed.', operation) {
    super(message)
    this.name = 'CloudinaryMediaError'
    this.code = 'CLOUDINARY_MEDIA_ERROR'
    this.operation = operation
  }
}

function safeOperationError(operation) {
  return new CloudinaryMediaError('Cloudinary media operation failed.', operation)
}

function logUploadFailure(error) {
  logger.error('Cloudinary homepage video upload failed', safeErrorDiagnostics(error))
}

export function createCloudinaryMediaService(config, client) {
  const cloudinary = configureCloudinary(config, client)
  const folder = config.cloudinary.videoFolder

  return Object.freeze({
    uploadVideo(stream, options = {}) {
      if (!stream || typeof stream.pipe !== 'function') {
        throw new CloudinaryMediaError('A readable video stream is required.', 'upload')
      }

      return new Promise((resolve, reject) => {
        let settled = false
        const finish = (callback, value) => {
          if (settled) return
          settled = true
          callback(value)
        }
        const rejectUpload = (error) => {
          if (settled) return
          logUploadFailure(error)
          finish(reject, safeOperationError('upload'))
        }

        let uploadStream
        try {
          uploadStream = cloudinary.uploader.upload_stream(
            {
              resource_type: 'video',
              type: 'upload',
              folder,
              overwrite: false,
              invalidate: true,
              ...options,
            },
            (error, result) => {
              if (error) {
                rejectUpload(error)
                return
              }
              if (!result?.secure_url || !result?.public_id) {
                rejectUpload(new Error('Cloudinary upload callback returned an invalid result.'))
                return
              }
              finish(resolve, {
                secureUrl: result.secure_url,
                publicId: result.public_id,
                resourceType: result.resource_type || 'video',
              })
            },
          )
          uploadStream.once?.('error', rejectUpload)
          stream.once?.('error', (error) => {
            if (error?.code === 'INVALID_VIDEO_SIGNATURE') finish(reject, error)
            else rejectUpload(error)
          })
          stream.pipe(uploadStream)
        } catch (error) {
          rejectUpload(error)
        }
      })
    },

    async deleteVideo(publicId) {
      if (typeof publicId !== 'string' || !publicId.trim()) {
        throw new CloudinaryMediaError('A Cloudinary public ID is required.', 'delete')
      }

      try {
        const result = await cloudinary.uploader.destroy(publicId, {
          resource_type: 'video',
          type: 'upload',
          invalidate: true,
        })
        if (!result || !['ok', 'not found'].includes(result.result)) {
          throw safeOperationError('delete')
        }
        return { publicId, result: result.result }
      } catch (error) {
        if (error instanceof CloudinaryMediaError) throw error
        throw safeOperationError('delete')
      }
    },
  })
}
