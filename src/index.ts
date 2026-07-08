import type { EventSourceStatus, UseEventSourceOptions, UseEventSourceReturn } from '@vueuse/core'
import type { FetchEventSourceInit } from '@microsoft/fetch-event-source'
import type { MaybeRefOrGetter, ShallowRef } from 'vue'
import { fetchEventSource, EventStreamContentType } from '@microsoft/fetch-event-source'
import { getCurrentScope, onScopeDispose, shallowRef, toRef, watch } from 'vue'

export type { EventSourceStatus }

export type UseFetchEventSourceOptions<Data = any> =
  Omit<UseEventSourceOptions<Data>, 'autoReconnect' | 'withCredentials'> &
  Omit<FetchEventSourceInit, 'signal' | 'onmessage' | 'onclose' | 'onerror'> & {
    autoReconnect?: boolean | {
      retries?: number | (() => boolean)
      delay?: number
      onFailed?: () => void
    }
  }

export type UseFetchEventSourceReturn<Events extends string[], Data = any> =
  Omit<UseEventSourceReturn<Events, Data>, 'eventSource' | 'error'> & {
    error: ShallowRef<unknown>
    controller: ShallowRef<AbortController | null>
  }

function resolveNestedOptions<T>(options: T | true): T {
  if (options === true)
    return {} as T
  return options
}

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

  const {
    immediate = true,
    autoConnect = true,
    autoReconnect,
    serializer = {
      read: (v?: string) => v as Data,
    },
    onopen: userOnOpen,
    ...restFetchInit
  } = options

  const eventSet = new Set<string>(events)

  const close = () => {
    if (typeof window === 'undefined') return
    if (currentController) {
      currentController.abort()
      currentController = null
      controller.value = null
    }
    status.value = 'CLOSED'
    explicitlyClosed = true
  }

  const _init = () => {
    if (explicitlyClosed || typeof urlRef.value === 'undefined')
      return

    const ac = new AbortController()
    currentController = ac
    controller.value = ac
    status.value = 'CONNECTING'

    const url = String(urlRef.value)

    fetchEventSource(url, {
      signal: ac.signal,
      openWhenHidden: restFetchInit.openWhenHidden ?? true,
      ...restFetchInit,
      onopen: async (response) => {
        if (ac !== currentController) return

        const contentType = response.headers.get('content-type')
        if (!contentType?.startsWith(EventStreamContentType)) {
          throw new Error(
            `Expected content-type to be ${EventStreamContentType}, got: ${contentType}`,
          )
        }

        status.value = 'OPEN'
        error.value = null

        if (userOnOpen) {
          await userOnOpen(response)
        }
      },
      onmessage: (ev) => {
        if (ac !== currentController) return

        lastEventId.value = ev.id || null

        if (ev.event === '' || ev.event === 'message') {
          event.value = null
          data.value = serializer.read(ev.data) ?? null
        } else if (eventSet.has(ev.event)) {
          event.value = ev.event as Events[number]
          data.value = serializer.read(ev.data) ?? null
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

        status.value = 'CLOSED'
        error.value = err

        if (explicitlyClosed) {
          throw err
        }

        if (autoReconnect === false) {
          throw err
        }

        const {
          retries = -1,
          delay = 1000,
          onFailed,
        } = resolveNestedOptions(autoReconnect ?? true)

        retried += 1

        if (typeof retries === 'number' && (retries < 0 || retried <= retries)) {
          return delay
        } else if (typeof retries === 'function' && retries()) {
          return delay
        } else {
          onFailed?.()
          throw err
        }
      },
    }).catch(() => {
      // errors are already handled in onerror; catch to prevent unhandled rejection
    })
  }

  const open = () => {
    if (typeof window === 'undefined') return
    close()
    explicitlyClosed = false
    retried = 0
    _init()
  }

  if (immediate)
    open()

  if (autoConnect)
    watch(urlRef, open)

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
