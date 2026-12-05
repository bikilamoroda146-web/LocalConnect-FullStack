import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HOMEPAGE_APPEARANCE_ID,
  getHomepageAppearance,
  publishHomepageVideo,
} from '../../src/services/homepage-appearance.service.js'

const current = {
  id: HOMEPAGE_APPEARANCE_ID,
  videoUrl: 'https://res.cloudinary.com/demo/video/upload/old.mp4',
  videoPublicId: 'localconnect/homepage/old',
}

function prismaWith({ existing = current, updateError = null } = {}) {
  const upsert = vi.fn(async () => {
    if (updateError) throw updateError
    return { id: HOMEPAGE_APPEARANCE_ID, videoUrl: 'https://res.cloudinary.com/demo/video/upload/new.mp4', videoPublicId: 'localconnect/homepage/new' }
  })
  const queryRaw = vi.fn(async () => [{ lock_acquired: 1 }])

  return {
    homepageAppearance: {
      findUnique: vi.fn(async () => existing && {
        videoUrl: existing.videoUrl,
        videoPublicId: existing.videoPublicId,
      }),
      upsert,
    },
    queryRaw,
    $transaction: vi.fn(async (callback) => callback({
      homepageAppearance: {
        upsert,
        findUnique: async () => existing,
      },
      $queryRaw: queryRaw,
    })),
  }
}

const media = {
  uploadVideo: vi.fn(async () => ({ secureUrl: 'https://res.cloudinary.com/demo/video/upload/new.mp4', publicId: 'localconnect/homepage/new', resourceType: 'video' })),
  deleteVideo: vi.fn(async (publicId) => ({ publicId, result: 'ok' })),
}

beforeEach(() => {
  vi.clearAllMocks()
  media.uploadVideo.mockResolvedValue({ secureUrl: 'https://res.cloudinary.com/demo/video/upload/new.mp4', publicId: 'localconnect/homepage/new', resourceType: 'video' })
  media.deleteVideo.mockImplementation(async (publicId) => ({ publicId, result: 'ok' }))
})

describe('homepage appearance service', () => {
  it('acquires the homepage advisory lock using an integer-returning query', async () => {
    const prisma = prismaWith()

    await publishHomepageVideo({
      prisma,
      media,
      stream: Readable.from(['video']),
      mimetype: 'video/mp4',
      size: 5,
    })

    expect(prisma.queryRaw).toHaveBeenCalledOnce()
    expect(prisma.queryRaw.mock.calls[0][0].join('?')).toContain(
      'SELECT 1::int AS lock_acquired FROM (SELECT pg_advisory_xact_lock',
    )
  })

  it('returns the shared published appearance', async () => {
    const prisma = prismaWith()
    await expect(getHomepageAppearance(prisma)).resolves.toEqual({
      videoUrl: current.videoUrl,
      videoPublicId: current.videoPublicId,
    })
    expect(prisma.homepageAppearance.findUnique).toHaveBeenCalledWith({ where: { id: HOMEPAGE_APPEARANCE_ID }, select: { videoUrl: true, videoPublicId: true } })
  })

  it('publishes the new video before deleting the previous asset', async () => {
    const prisma = prismaWith()
    const order = []
    media.uploadVideo.mockImplementationOnce(async () => { order.push('upload'); return { secureUrl: 'new-url', publicId: 'new-id', resourceType: 'video' } })
    prisma.homepageAppearance.upsert.mockImplementationOnce(async () => { order.push('database'); return { videoUrl: 'new-url', videoPublicId: 'new-id' } })
    media.deleteVideo.mockImplementationOnce(async () => { order.push('delete'); return { result: 'ok' } })

    await expect(publishHomepageVideo({ prisma, media, stream: Readable.from(['video']), mimetype: 'video/mp4', size: 5 })).resolves.toEqual({ videoUrl: 'new-url', videoPublicId: 'new-id' })
    expect(order).toEqual(['upload', 'database', 'delete'])
    expect(media.deleteVideo).toHaveBeenCalledWith(current.videoPublicId)
  })

  it('keeps publication successful when the old asset cannot be removed afterward', async () => {
    const prisma = prismaWith()
    media.deleteVideo.mockRejectedValueOnce(new Error('Cloudinary cleanup unavailable'))

    await expect(publishHomepageVideo({ prisma, media, stream: Readable.from(['video']), mimetype: 'video/mp4', size: 5 }))
      .resolves.toMatchObject({ videoPublicId: 'localconnect/homepage/new' })
    expect(prisma.homepageAppearance.upsert).toHaveBeenCalled()
  })

  it('does not write or delete when Cloudinary upload fails', async () => {
    const prisma = prismaWith()
    media.uploadVideo.mockRejectedValueOnce(new Error('provider failure'))

    await expect(publishHomepageVideo({ prisma, media, stream: Readable.from(['video']), mimetype: 'video/mp4', size: 5 })).rejects.toThrow()
    expect(prisma.homepageAppearance.upsert).not.toHaveBeenCalled()
    expect(media.deleteVideo).not.toHaveBeenCalled()
  })

  it('cleans up the new asset when the database publish fails', async () => {
    const prisma = prismaWith({ updateError: new Error('database failure') })

    await expect(publishHomepageVideo({ prisma, media, stream: Readable.from(['video']), mimetype: 'video/mp4', size: 5 })).rejects.toThrow()
    expect(media.deleteVideo).toHaveBeenCalledWith('localconnect/homepage/new')
    expect(media.deleteVideo).not.toHaveBeenCalledWith(current.videoPublicId)
  })

  it('rejects invalid or oversized videos before upload', async () => {
    const prisma = prismaWith()

    await expect(publishHomepageVideo({ prisma, media, stream: Readable.from(['video']), mimetype: 'video/avi', size: 5 })).rejects.toMatchObject({ code: 'INVALID_VIDEO' })
    await expect(publishHomepageVideo({ prisma, media, stream: Readable.from(['video']), mimetype: 'video/mp4', size: 50 * 1024 * 1024 + 1 })).rejects.toMatchObject({ code: 'VIDEO_TOO_LARGE' })
    expect(media.uploadVideo).not.toHaveBeenCalled()
  })
})
