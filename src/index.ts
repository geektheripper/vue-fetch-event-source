import type { EventSourceStatus, UseEventSourceOptions, UseEventSourceReturn } from '@vueuse/core'
import type { FetchEventSourceInit } from '@microsoft/fetch-event-source'
import type { MaybeRefOrGetter, ShallowRef } from 'vue'
import { fetchEventSource, EventStreamContentType } from '@microsoft/fetch-event-source'
import { getCurrentScope, onScopeDispose, shallowRef, toRef, toValue, watch } from 'vue'

declare const process: { env?: { NODE_ENV?: string } } | undefined

export type { EventSourceStatus }

export interface SseMessage<Data = unknown> {
  event: string | null
  data: Data
  id: string | null
}

export class SseResponseError extends Error {
  constructor(
    public status: number,
    public body: unknown,
    message?: string,
  ) {
    super(
      message
        ?? (typeof body === 'object' && body !== null
          ? (body as any).error ?? (body as any).message ?? `HTTP ${status}`
          : `HTTP ${status}`),
    )
    this.name = 'SseResponseError'
  }
}

export type UseFetchEventSourceOptions<Data = any> =
  Omit<UseEventSourceOptions<Data>, 'autoReconnect' | 'withCredentials'> &
  Omit<FetchEventSourceInit, 'signal' | 'onmessage' | 'onclose' | 'onerror' | 'body' | 'headers'> & {
    autoReconnect?: boolean | {
      retries?: number | (() => boolean)
      delay?: number
      onFailed?: () => void
    }
    body?: MaybeRefOrGetter<BodyInit | null | undefined>
    headers?: MaybeRefOrGetter<Record<string, string> | undefined>
    onEvent?: (msg: SseMessage<Data>) => void
  }

export type UseFetchEventSourceReturn<Events extends string[], Data = any> =
  Omit<UseEventSourceReturn<Events, Data>, 'eventSource' | 'error' | 'open'> & {
    error: ShallowRef<unknown>
    controller: ShallowRef<AbortController | null>
    open: (overrides?: { body?: BodyInit | null; headers?: Record<string, string> }) => void
  }

function resolveNestedOptions<T>(options: T | true): T {
  if (options === true)
    return {} as T
  return options
}

let hasWarnedNonIdempotentReconnect = false

export function useFetchEventSource<Events extends string[], Data = any>(
  url: MaybeRefOrGetter<string | URL | undefined>,
  events: Events = [] as unknown as Events,
  options: UseFetchEventSourceOptions<Data> = {},
): UseFetchEventSourceReturn<Events, Data> {
  const event: ShallowRef<string | null> = shallowRef(null)
  const data: ShallowRef<Data | null> = shallowRef(null)
  const status = shallowRef<EventSourceStatus>('CONNECTING')
  const controller = shallowRef<AbortController | null>(null)
  const error = shallowRef<unknown>(null)
  const urlRef = toRef(url)
  const lastEventId = shallowRef<string | null>(null)

  let explicitlyClosed = false
  let retried = 0
  let currentController: AbortController | null = null
  let openOverrides: { body?: BodyInit | null; headers?: Record<string, string> } | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  const {
    immediate = true,
    autoConnect = true,
    autoReconnect: autoReconnectOption,
    serializer = {
      read: (v?: string) => v as Data,
    },
    onopen: userOnOpen,
    onEvent,
    body: bodyOption,
    headers: headersOption,
    ...restFetchInit
  } = options

  const eventSet = new Set<string>(events)

  const method = (restFetchInit.method ?? 'GET').toUpperCase()
  const isIdempotent = method === 'GET' || method === 'HEAD'

  let autoReconnect = autoReconnectOption
  if (autoReconnect === undefined && !isIdempotent) {
    autoReconnect = false
  }

  if (typeof process !== 'undefined' && (process as any).env?.NODE_ENV !== 'production') {
    if (autoReconnectOption !== undefined && autoReconnectOption !== false && !isIdempotent) {
      if (!hasWarnedNonIdempotentReconnect) {
        hasWarnedNonIdempotentReconnect = true
        console.warn(
          `[vue-fetch-event-source] autoReconnect is enabled for ${method} requests. `
          + 'This will re-send the request body on retry, which may cause duplicate side effects.',
        )
      }
    }
  }

  const close = () => {
    clearTimeout(retryTimer)
    retryTimer = undefined
    if (currentController) {
      currentController.abort()
      currentController = null
      controller.value = null
    }
    status.value = 'CLOSED'
    explicitlyClosed = true
  }

  const _init = (isReconnect = false) => {
    if (explicitlyClosed || typeof urlRef.value === 'undefined')
      return

    const ac = new AbortController()
    currentController = ac
    controller.value = ac
    status.value = 'CONNECTING'

    const url = String(urlRef.value)
    const resolvedBody = openOverrides && 'body' in openOverrides ? openOverrides.body : toValue(bodyOption)
    let resolvedHeaders: Record<string, string> | undefined = openOverrides && 'headers' in openOverrides ? openOverrides.headers : toValue(headersOption)

    if (isReconnect && lastEventId.value) {
      resolvedHeaders = { ...resolvedHeaders, 'last-event-id': lastEventId.value }
    }

    fetchEventSource(url, {
      signal: ac.signal,
      openWhenHidden: restFetchInit.openWhenHidden ?? true,
      ...restFetchInit,
      ...(resolvedBody != null ? { body: resolvedBody } : {}),
      ...(resolvedHeaders != null ? { headers: resolvedHeaders } : {}),
      onopen: async (response) => {
        if (ac !== currentController) return

        if (!response.ok) {
          let body: unknown
          try {
            const text = await response.text()
            try {
              body = JSON.parse(text)
            }
            catch {
              body = text
            }
          }
          catch {
            body = null
          }
          throw new SseResponseError(response.status, body)
        }

        const contentType = response.headers.get('content-type')
        if (!contentType?.startsWith(EventStreamContentType)) {
          throw new SseResponseError(
            response.status,
            null,
            `Expected content-type to be ${EventStreamContentType}, got: ${contentType}`,
          )
        }

        status.value = 'OPEN'
        error.value = null
        retried = 0

        if (userOnOpen) {
          await userOnOpen(response)
        }
      },
      onmessage: (ev) => {
        if (ac !== currentController) return

        lastEventId.value = ev.id || null

        const shouldProcess = ev.event === '' || ev.event === 'message' || eventSet.has(ev.event)

        if (shouldProcess) {
          event.value = (ev.event && ev.event !== 'message' ? ev.event as Events[number] : null)
          data.value = serializer.read(ev.data) ?? null

          if (onEvent) {
            try {
              onEvent({
                event: ev.event && ev.event !== 'message' ? ev.event as Events[number] : null,
                data: data.value as Data,
                id: ev.id || null,
              })
            }
            catch (e) {
              console.error('[vue-fetch-event-source] onEvent callback error:', e)
            }
          }
        }
      },
      onclose: () => {
        if (ac !== currentController) return
        status.value = 'CLOSED'
      },
      onerror: (err) => {
        if (ac !== currentController) {
          throw err
        }

        error.value = err

        if (err instanceof SseResponseError && err.status < 500) {
          status.value = 'CLOSED'
          throw err
        }

        if (explicitlyClosed) {
          status.value = 'CLOSED'
          throw err
        }

        if (autoReconnect === false) {
          status.value = 'CLOSED'
          throw err
        }

        const {
          retries = -1,
          delay = 1000,
          onFailed,
        } = resolveNestedOptions(autoReconnect ?? true)

        retried += 1

        if (typeof retries === 'number' && (retries < 0 || retried <= retries)) {
          status.value = 'CONNECTING'
          retryTimer = setTimeout(() => _init(true), delay)
          throw err
        }
        else if (typeof retries === 'function' && retries()) {
          status.value = 'CONNECTING'
          retryTimer = setTimeout(() => _init(true), delay)
          throw err
        }
        else {
          status.value = 'CLOSED'
          onFailed?.()
          throw err
        }
      },
    }).catch(() => {
      // errors are already handled in onerror; catch to prevent unhandled rejection
    })
  }

  const open = (overrides?: { body?: BodyInit | null; headers?: Record<string, string> }) => {
    if (typeof window === 'undefined') return
    clearTimeout(retryTimer)
    retryTimer = undefined
    close()
    explicitlyClosed = false
    retried = 0
    openOverrides = overrides
    _init()
  }

  if (immediate) {
    status.value = 'CONNECTING'
    open()
  }
  else {
    status.value = 'CLOSED'
  }

  if (autoConnect)
    watch(urlRef, () => open())

  if (getCurrentScope()) {
    onScopeDispose(close)
  }

  return {
    event,
    data,
    status,
    error,
    close,
    open,
    controller,
    lastEventId,
  }
}
