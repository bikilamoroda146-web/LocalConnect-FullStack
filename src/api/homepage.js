import { getCsrfToken, requestJson } from './auth'

const VIDEO_ENDPOINT = '/api/v1/admin/homepage/video'

export async function fetchHomepageAppearance() {
  const body = await requestJson('/api/v1/homepage/appearance')
  return body.data
}

function parseResponse(xhr) {
  try { return JSON.parse(xhr.responseText || '{}') } catch { return {} }
}

function uploadRequest(file, csrfToken, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const formData = new FormData()
    formData.append('video', file)
    xhr.open('POST', VIDEO_ENDPOINT)
    xhr.withCredentials = true
    xhr.setRequestHeader('X-CSRF-Token', csrfToken)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100))
    }
    xhr.onerror = () => reject(new Error('The video could not be uploaded. Check your connection and try again.'))
    xhr.onabort = () => reject(new Error('The video upload was cancelled.'))
    xhr.onload = () => {
      const body = parseResponse(xhr)
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100)
        resolve(body.data)
        return
      }
      const error = new Error(body?.error?.message || 'The video could not be published.')
      error.status = xhr.status
      error.code = body?.error?.code
      reject(error)
    }
    xhr.send(formData)
  })
}

export async function publishHomepageVideo(file, onProgress) {
  let token = await getCsrfToken()
  try {
    return await uploadRequest(file, token, onProgress)
  } catch (error) {
    if (error.status !== 403 && error.code !== 'CSRF_INVALID') throw error
    token = await getCsrfToken()
    return uploadRequest(file, token, onProgress)
  }
}
