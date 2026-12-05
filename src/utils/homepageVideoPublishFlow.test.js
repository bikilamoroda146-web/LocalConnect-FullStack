import assert from 'node:assert/strict'
import test from 'node:test'
import { publishVideoAndRefresh } from './homepageVideoPublishFlow.js'

test('keeps publication success and returns a separate warning when preview refresh fails', async () => {
  let published = false
  const publish = async () => { published = true }
  const refresh = async () => { throw new Error('refresh failed') }

  const messages = await publishVideoAndRefresh({ publish, refresh })

  assert.equal(published, true)
  assert.equal(messages.success, 'Background video published for all visitors and devices.')
  assert.equal(messages.warning, 'The video was published, but the displayed preview could not be refreshed. Reload this page to see it.')
})
