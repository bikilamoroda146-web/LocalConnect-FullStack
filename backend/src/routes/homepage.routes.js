import { Router } from 'express'
import { getHomepageAppearance } from '../controllers/homepage.controller.js'

export function homepageRoutes({ prisma }) {
  const router = Router()
  router.get('/appearance', getHomepageAppearance(prisma))
  return router
}
