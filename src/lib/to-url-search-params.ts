import { parseMtime } from '../lib/files/utils.ts'
import { modeToString } from './mode-to-string.ts'

export function toUrlSearchParams ({ arg, searchParams, hashAlg, mtime, mode, ...options }: any = {}): URLSearchParams {
  if (searchParams != null) {
    options = {
      ...options,
      ...searchParams
    }
  }

  if (hashAlg != null) {
    options.hash = hashAlg
  }

  if (mtime != null) {
    mtime = parseMtime(mtime)

    options.mtime = mtime.secs
    options.mtimeNsecs = mtime.nsecs
  }

  if (mode != null) {
    options.mode = modeToString(mode)
  }

  if (
    (typeof options.timeout === 'number' ||
      (typeof options.timeout === 'string' && options.timeout.trim() !== '')) &&
    !Number.isNaN(Number(options.timeout))
  ) {
    // server API expects timeouts as strings
    options.timeout = `${options.timeout}ms`
  }

  if (arg === undefined || arg === null) {
    arg = []
  } else if (!Array.isArray(arg)) {
    arg = [arg]
  }

  // Filter out undefined and null values to avoid sending "undefined" or "null" as strings
  const filteredOptions: Record<string, any> = {}
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined && value !== null) {
      filteredOptions[key] = value
    }
  }

  const urlSearchParams = new URLSearchParams(filteredOptions)

  arg.forEach((arg: any) => {
    urlSearchParams.append('arg', arg)
  })

  return urlSearchParams
}
