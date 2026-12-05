import { v2 as cloudinary } from 'cloudinary'

export class CloudinaryConfigurationError extends Error {
  constructor(message = 'Cloudinary is not configured.') {
    super(message)
    this.name = 'CloudinaryConfigurationError'
    this.code = 'CLOUDINARY_NOT_CONFIGURED'
  }
}

export function configureCloudinary(config, client = cloudinary) {
  const settings = config?.cloudinary
  if (!settings?.cloudName || !settings?.apiKey || !settings?.apiSecret) {
    throw new CloudinaryConfigurationError()
  }

  client.config({
    cloud_name: settings.cloudName,
    api_key: settings.apiKey,
    api_secret: settings.apiSecret,
    secure: true,
  })

  return client
}
