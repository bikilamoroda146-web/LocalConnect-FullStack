const PUBLISH_SUCCESS = 'Background video published for all visitors and devices.'
const PREVIEW_REFRESH_WARNING = 'The video was published, but the displayed preview could not be refreshed. Reload this page to see it.'

export async function publishVideoAndRefresh({ publish, refresh }) {
  await publish()

  let refreshFailed = false
  try {
    const result = await refresh()
    refreshFailed = Boolean(result?.refreshError)
  } catch {
    refreshFailed = true
  }

  return {
    success: PUBLISH_SUCCESS,
    warning: refreshFailed ? PREVIEW_REFRESH_WARNING : '',
  }
}
