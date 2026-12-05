import { Router } from 'express'
import { decidePendingProvider, getPendingProviders, getAdminUsers, changeAdminUserStatus } from '../controllers/admin.controller.js'
import { requireAuth } from '../middleware/requireAuth.js'
import { requireAdmin } from '../middleware/requireAdmin.js'
import { requireCsrf } from '../middleware/requireCsrf.js'
import { parseHomepageVideo } from '../middleware/homepage-video-upload.js'
import { uploadHomepageVideo } from '../controllers/homepage.controller.js'
import { createRateLimiter } from '../middleware/rateLimit.js'

const defaultHomepageVideoRateLimit = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => req.auth?.user?.id ?? req.ip,
})

export function adminRoutes({ prisma, config, cloudinaryMedia, homepageVideoRateLimit = defaultHomepageVideoRateLimit }) {
  const router = Router()
  router.use(requireAuth({ prisma, config }), requireAdmin)
  router.get('/users', getAdminUsers(prisma))
  router.patch('/users/:userId/status', requireCsrf(config), changeAdminUserStatus(prisma))
  router.get('/providers/pending', getPendingProviders(prisma))
  router.post('/providers/:providerId/approve', requireCsrf(config), decidePendingProvider(prisma, 'approve'))
  router.post('/providers/:providerId/reject', requireCsrf(config), decidePendingProvider(prisma, 'reject'))
  router.post('/homepage/video', requireCsrf(config), homepageVideoRateLimit, parseHomepageVideo(cloudinaryMedia), uploadHomepageVideo(prisma, cloudinaryMedia))
  return router
}
