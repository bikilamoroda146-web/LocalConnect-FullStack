import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_HOMEPAGE_APPEARANCE, getHomepageAppearance } from '../utils/homepageAppearance'
import { fetchHomepageAppearance } from '../api/homepage'

export default function useHomepageAppearance() {
  const [appearance, setAppearance] = useState(DEFAULT_HOMEPAGE_APPEARANCE)
  const [imageUrl, setImageUrl] = useState(null)
  const [videoUrl, setVideoUrl] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const imageUrlRef = useRef(null)
  const activeRef = useRef(true)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [localResult, sharedResult] = await Promise.allSettled([
        getHomepageAppearance(),
        fetchHomepageAppearance(),
      ])
      const saved = localResult.status === 'fulfilled' ? localResult.value : DEFAULT_HOMEPAGE_APPEARANCE
      const shared = sharedResult.status === 'fulfilled' ? sharedResult.value : { videoUrl: null }
      const sharedError = sharedResult.status === 'rejected' ? sharedResult.reason : null
      if (sharedError && activeRef.current) {
        setError(sharedError.message || 'Could not load the published homepage video.')
      }
      const nextUrl = saved.image ? URL.createObjectURL(saved.image) : null
      // Video is always sourced from the shared backend. Never read the legacy
      // browser-local video blob from IndexedDB.
      const nextVideoUrl = shared.videoUrl || null
      if (!activeRef.current) {
        if (nextUrl) URL.revokeObjectURL(nextUrl)
        return { ...saved, video: null, videoUrl: nextVideoUrl, refreshError: sharedError }
      }
      if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current)
      imageUrlRef.current = nextUrl
      setAppearance({ ...saved, video: null, videoUrl: nextVideoUrl })
      setImageUrl(nextUrl)
      setVideoUrl(nextVideoUrl)
      return { ...saved, video: null, videoUrl: nextVideoUrl, refreshError: sharedError }
    } catch (loadError) {
      if (activeRef.current) setError(loadError.message || 'Could not load the saved homepage appearance.')
      throw loadError
    } finally {
      if (activeRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    activeRef.current = true
    refresh().catch(() => {})
    return () => {
      activeRef.current = false
      if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current)
      imageUrlRef.current = null
    }
  }, [refresh])

  return { appearance, imageUrl, videoUrl, loading, error, refresh }
}
