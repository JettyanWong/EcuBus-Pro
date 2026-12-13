import { EventEmitter } from 'events'
import path from 'path'
import TOSUN from './../build/Release/tosun.node'
import {
  CAN_ERROR_ID,
  CAN_ID_TYPE,
  CanBaseInfo,
  CanDevice,
  CanError,
  CanMessage,
  CanMsgType,
  getTsUs
} from '../../share/can'
import { CanLOG } from '../../log'
import { CanBase } from '../base'
import { decodeTosunFrame, encodeTosunFrame, TosunNativeFrame } from './frame'

interface StatusResult {
  code: number
}

interface ScanResult extends StatusResult {
  count: number
}

interface DeviceInfoResult extends StatusResult {
  manufacturer: string
  product: string
  serial: string
}

interface ConnectResult extends StatusResult {
  handle: number
}

interface ChannelCountResult extends StatusResult {
  count: number
  fdSupported: boolean
}

interface ReceiveResult extends StatusResult {
  frames: TosunNativeFrame[]
}

interface ErrorDescriptionResult extends StatusResult {
  description: string
}

interface TosunNative {
  loadLibrary(path: string): void
  initialize(enableLog: boolean, enableErrorReport: boolean, enableRawData: boolean): void
  finalize(): void
  scanDevices(): ScanResult
  getDeviceInfo(index: number): DeviceInfoResult
  connect(serial: string): ConnectResult
  disconnect(handle: number): number
  getCanChannelCount(handle: number): ChannelCountResult
  configureCan(handle: number, channel: number, rateKbps: number, termination120: boolean): number
  configureCanFd(
    handle: number,
    channel: number,
    arbitrationKbps: number,
    dataKbps: number,
    controllerType: number,
    controllerMode: number,
    termination120: boolean
  ): number
  transmitCan(handle: number, frame: TosunNativeFrame): number
  transmitCanFd(handle: number, frame: TosunNativeFrame): number
  receiveCan(handle: number, channel: number, maxCount: number, includeTx: boolean): ReceiveResult
  receiveCanFd(handle: number, channel: number, maxCount: number, includeTx: boolean): ReceiveResult
  clearCan(handle: number, channel: number): number
  clearCanFd(handle: number, channel: number): number
  getErrorDescription(code: number): ErrorDescriptionResult
}

interface OpenDevice {
  handle: number
  channels: Set<number>
}

interface PendingWrite {
  resolve: (value: number) => void
  reject: (reason: CanError) => void
  msgType: CanMsgType
  data: Buffer
  extra?: { database?: string; name?: string }
  timer: NodeJS.Timeout
}

const native = TOSUN as TosunNative
const openedDevices = new Map<string, OpenDevice>()
let libraryUsers = 0
let dllPath = ''

function getErrorDescription(code: number): string {
  try {
    const result = native.getErrorDescription(code)
    return result.description || `TSCAN error ${code}`
  } catch (error) {
    return `TSCAN error ${code}: ${error instanceof Error ? error.message : String(error)}`
  }
}

function checkStatus(code: number, operation: string): void {
  if (code !== 0) {
    throw new Error(`${operation} failed (${code}): ${getErrorDescription(code)}`)
  }
}

function checkConnectStatus(code: number, operation: string): void {
  if (code !== 0 && code !== 5) {
    throw new Error(`${operation} failed (${code}): ${getErrorDescription(code)}`)
  }
}

function acquireLibrary(): void {
  if (libraryUsers === 0) {
    const libraryPath = process.env.ECUBUS_TSCAN_DLL || path.join(dllPath, 'libTSCAN.dll')
    native.loadLibrary(libraryPath)
    native.initialize(true, false, true)
  }
  libraryUsers++
}

function releaseLibrary(): void {
  libraryUsers--
  if (libraryUsers === 0) {
    native.finalize()
  }
}

function parseHandle(handle: string): { serial: string; channel: number } {
  const separator = handle.lastIndexOf('|')
  if (separator < 1) {
    throw new Error(`Invalid TOSUN handle: ${handle}`)
  }
  const channel = Number(handle.slice(separator + 1))
  if (!Number.isInteger(channel) || channel < 0) {
    throw new Error(`Invalid TOSUN channel: ${handle}`)
  }
  return { serial: handle.slice(0, separator), channel }
}

export class TOSUN_CAN extends CanBase {
  event: EventEmitter
  info: CanBaseInfo
  log: CanLOG
  id: string
  closed = false

  private readonly serial: string
  private readonly channel: number
  private readonly handle!: number
  private readonly startTime = getTsUs()
  private readonly pendingBaseCmds = new Map<string, PendingWrite[]>()
  private readonly rejectBaseMap = new Map<
    number,
    { reject: (reason: CanError) => void; msgType: CanMsgType }
  >()
  private readonly readAbort = new AbortController()
  private pollTimer?: NodeJS.Timeout
  private tsOffset?: number
  private cnt = 0

  constructor(info: CanBaseInfo) {
    super()
    this.info = info
    this.id = info.id
    const target = parseHandle(info.handle)
    this.serial = target.serial
    this.channel = target.channel
    this.event = new EventEmitter()
    this.log = new CanLOG('TOSUN', info.name, info.id, this.event)

    acquireLibrary()
    let device = openedDevices.get(this.serial)
    let channelAdded = false
    try {
      if (!device) {
        const result = native.connect(this.serial)
        checkConnectStatus(result.code, 'Connect TOSUN device')
        device = { handle: result.handle, channels: new Set() }
        openedDevices.set(this.serial, device)
      }
      this.handle = device.handle
      if (device.channels.has(this.channel)) {
        throw new Error(`TOSUN channel ${this.channel} is already in use`)
      }
      const channelInfo = native.getCanChannelCount(this.handle)
      checkStatus(channelInfo.code, 'Get CAN channel count')
      if (this.channel >= channelInfo.count) {
        throw new Error(`TOSUN channel ${this.channel} does not exist`)
      }
      if (info.canfd && !channelInfo.fdSupported) {
        throw new Error('The selected TOSUN device does not support CAN FD')
      }
      device.channels.add(this.channel)
      channelAdded = true

      if (info.canfd) {
        if (!info.bitratefd?.freq) {
          throw new Error('CAN FD data bitrate is not set')
        }
        checkStatus(
          native.configureCanFd(
            this.handle,
            this.channel,
            info.bitrate.freq / 1000,
            info.bitratefd.freq / 1000,
            info.tosunControllerType ?? 1,
            info.tosunControllerMode ?? 0,
            info.tosunRes ?? false
          ),
          'Configure CAN FD channel'
        )
        checkStatus(native.clearCanFd(this.handle, this.channel), 'Clear CAN FD receive buffer')
      } else {
        checkStatus(
          native.configureCan(
            this.handle,
            this.channel,
            info.bitrate.freq / 1000,
            info.tosunRes ?? false
          ),
          'Configure CAN channel'
        )
        checkStatus(native.clearCan(this.handle, this.channel), 'Clear CAN receive buffer')
      }
      this.attachCanMessage(this.busloadCb)
      this.schedulePoll()
    } catch (error) {
      if (device && channelAdded) {
        device.channels.delete(this.channel)
        if (device.channels.size === 0) {
          native.disconnect(device.handle)
          openedDevices.delete(this.serial)
        }
      } else if (
        device &&
        openedDevices.get(this.serial) === device &&
        device.channels.size === 0
      ) {
        native.disconnect(device.handle)
        openedDevices.delete(this.serial)
      }
      this.log.close()
      releaseLibrary()
      throw error
    }
  }

  static loadDllPath(libPath: string) {
    dllPath = libPath
  }

  static override getValidDevices(): CanDevice[] {
    if (process.platform !== 'win32') {
      return []
    }
    const devices: CanDevice[] = []
    acquireLibrary()
    try {
      const scan = native.scanDevices()
      checkStatus(scan.code, 'Scan TOSUN devices')
      for (let index = 0; index < scan.count; index++) {
        const info = native.getDeviceInfo(index)
        checkStatus(info.code, `Get TOSUN device ${index} information`)
        const opened = openedDevices.get(info.serial)
        let handle = opened?.handle
        let channelCount: number
        let fdSupported: boolean
        if (handle == undefined) {
          const connection = native.connect(info.serial)
          checkConnectStatus(connection.code, `Connect TOSUN device ${info.serial}`)
          handle = connection.handle
          try {
            const channels = native.getCanChannelCount(handle)
            checkStatus(channels.code, `Get CAN channel count for ${info.serial}`)
            channelCount = channels.count
            fdSupported = channels.fdSupported
          } finally {
            checkStatus(native.disconnect(handle), `Disconnect TOSUN device ${info.serial}`)
          }
        } else {
          const channels = native.getCanChannelCount(handle)
          checkStatus(channels.code, `Get CAN channel count for ${info.serial}`)
          channelCount = channels.count
          fdSupported = channels.fdSupported
        }
        for (let channel = 0; channel < channelCount; channel++) {
          devices.push({
            label: `${info.manufacturer} ${info.product} CH${channel + 1}`,
            id: `TOSUN_${info.serial}_CH${channel + 1}`,
            handle: `${info.serial}|${channel}`,
            serialNumber: info.serial,
            busy: opened?.channels.has(channel),
            extra: { tosun: { fdSupported } }
          })
        }
      }
      return devices
    } finally {
      releaseLibrary()
    }
  }

  static override getLibVersion(): string {
    return process.platform === 'win32' ? 'TSCAN API' : 'only support windows'
  }

  setOption(cmd: string, val: any): any {
    return this._setOption(cmd, val)
  }

  private schedulePoll() {
    if (this.closed) {
      return
    }
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined
      this.poll()
      this.schedulePoll()
    }, 1)
  }

  private poll() {
    if (this.closed) {
      return
    }
    try {
      const result = this.info.canfd
        ? native.receiveCanFd(this.handle, this.channel, 256, true)
        : native.receiveCan(this.handle, this.channel, 256, true)
      checkStatus(result.code, 'Receive CAN frames')
      for (const frame of result.frames) {
        this.handleFrame(frame)
      }
    } catch (error) {
      this.log.error(
        getTsUs() - this.startTime,
        error instanceof Error ? error.message : String(error)
      )
      this.close()
    }
  }

  private handleFrame(frame: TosunNativeFrame) {
    const decoded = decodeTosunFrame(frame)
    if (this.tsOffset == undefined) {
      this.tsOffset = decoded.ts - (getTsUs() - this.startTime)
    }
    const ts = decoded.ts - this.tsOffset
    if (decoded.error) {
      this.log.error(ts, `bus error, CAN ID 0x${decoded.id.toString(16)}`)
      return
    }

    const cmdId = this.getReadBaseId(decoded.id, decoded.msgType)
    if (decoded.direction === 'OUT') {
      const items = this.pendingBaseCmds.get(cmdId)
      const item = items?.shift()
      if (!item) {
        return
      }
      if (items?.length === 0) {
        this.pendingBaseCmds.delete(cmdId)
      }
      clearTimeout(item.timer)
      const message: CanMessage = {
        device: this.info.name,
        dir: 'OUT',
        id: decoded.id,
        data: decoded.data,
        dlc: decoded.dlc,
        ts,
        msgType: decoded.msgType,
        database: item.extra?.database,
        name: item.extra?.name
      }
      this.log.canBase(message)
      this.event.emit(cmdId, message)
      item.resolve(ts)
      return
    }

    const message: CanMessage = {
      device: this.info.name,
      dir: 'IN',
      id: decoded.id,
      data: decoded.data,
      dlc: decoded.dlc,
      ts,
      msgType: decoded.msgType,
      database: this.info.database
    }
    this.log.canBase(message)
    this.event.emit(cmdId, message)
  }

  writeBase(
    id: number,
    msgType: CanMsgType,
    data: Buffer,
    extra?: { database?: string; name?: string }
  ): Promise<number> {
    if (msgType.canfd && !this.info.canfd) {
      return Promise.reject(
        new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data, 'CAN FD is disabled')
      )
    }
    let frame: TosunNativeFrame
    let payload: Buffer
    try {
      frame = encodeTosunFrame(this.channel, id, msgType, data)
      payload = frame.data
    } catch (error) {
      return Promise.reject(
        new CanError(
          CAN_ERROR_ID.CAN_PARAM_ERROR,
          msgType,
          data,
          error instanceof Error ? error.message : String(error)
        )
      )
    }

    return new Promise<number>((resolve, reject) => {
      const cmdId = this.getReadBaseId(id, msgType)
      const ackOff = this.info.canfd && this.info.tosunControllerMode === 1
      const item: PendingWrite = {
        resolve,
        reject,
        msgType,
        data: payload,
        extra,
        timer: setTimeout(() => {
          const items = this.pendingBaseCmds.get(cmdId)
          const index = items?.indexOf(item) ?? -1
          if (items && index >= 0) {
            items.splice(index, 1)
            if (items.length === 0) {
              this.pendingBaseCmds.delete(cmdId)
            }
          }
          reject(
            new CanError(CAN_ERROR_ID.CAN_READ_TIMEOUT, msgType, data, 'transmit confirmation')
          )
        }, 1000)
      }
      const items = this.pendingBaseCmds.get(cmdId)
      if (items) {
        items.push(item)
      } else {
        this.pendingBaseCmds.set(cmdId, [item])
      }

      try {
        const code = msgType.canfd || ackOff
          ? native.transmitCanFd(this.handle, frame)
          : native.transmitCan(this.handle, frame)
        if (code !== 0) {
          throw new Error(getErrorDescription(code))
        }
        if (ackOff) {
          clearTimeout(item.timer)
          const pending = this.pendingBaseCmds.get(cmdId)
          const index = pending?.indexOf(item) ?? -1
          if (pending && index >= 0) {
            pending.splice(index, 1)
            if (pending.length === 0) {
              this.pendingBaseCmds.delete(cmdId)
            }
          }
          resolve(getTsUs() - this.startTime)
        }
      } catch (error) {
        clearTimeout(item.timer)
        const pending = this.pendingBaseCmds.get(cmdId)
        const index = pending?.indexOf(item) ?? -1
        if (pending && index >= 0) {
          pending.splice(index, 1)
          if (pending.length === 0) {
            this.pendingBaseCmds.delete(cmdId)
          }
        }
        reject(
          new CanError(
            CAN_ERROR_ID.CAN_INTERNAL_ERROR,
            msgType,
            data,
            error instanceof Error ? error.message : String(error)
          )
        )
      }
    })
  }

  readBase(
    id: number,
    msgType: CanMsgType,
    timeout: number
  ): Promise<{ data: Buffer; ts: number }> {
    return new Promise<{ data: Buffer; ts: number }>((resolve, reject) => {
      const cmdId = this.getReadBaseId(id, msgType)
      const cnt = this.cnt++
      this.rejectBaseMap.set(cnt, { reject, msgType })

      const cleanup = () => {
        this.rejectBaseMap.delete(cnt)
        this.event.off(cmdId, readCb)
        clearTimeout(timer)
      }
      const readCb = (value: CanMessage | CanError) => {
        if (!this.rejectBaseMap.has(cnt)) {
          return
        }
        cleanup()
        if (value instanceof CanError) {
          reject(value)
        } else {
          resolve({ data: value.data, ts: value.ts ?? 0 })
        }
      }
      const timer = setTimeout(() => {
        if (!this.rejectBaseMap.has(cnt)) {
          return
        }
        cleanup()
        reject(new CanError(CAN_ERROR_ID.CAN_READ_TIMEOUT, msgType))
      }, timeout)
      this.readAbort.signal.addEventListener(
        'abort',
        () => {
          if (!this.rejectBaseMap.has(cnt)) {
            return
          }
          cleanup()
          reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType))
        },
        { once: true }
      )
      this.event.once(cmdId, readCb)
    })
  }

  getReadBaseId(id: number, msgType: CanMsgType): string {
    return `${id}-${msgType.canfd ? msgType.brs : false}-${msgType.remote}-${msgType.canfd}-${msgType.idType}`
  }

  close() {
    if (this.closed) {
      return
    }
    this.closed = true
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = undefined
    }
    this.readAbort.abort()

    for (const value of this.rejectBaseMap.values()) {
      value.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, value.msgType))
    }
    this.rejectBaseMap.clear()

    for (const items of this.pendingBaseCmds.values()) {
      for (const item of items) {
        clearTimeout(item.timer)
        item.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, item.msgType, item.data))
      }
    }
    this.pendingBaseCmds.clear()

    try {
      const code = this.info.canfd
        ? native.clearCanFd(this.handle, this.channel)
        : native.clearCan(this.handle, this.channel)
      if (code !== 0) {
        this.log.error(getTsUs() - this.startTime, getErrorDescription(code))
      }
    } catch (error) {
      this.log.error(
        getTsUs() - this.startTime,
        error instanceof Error ? error.message : String(error)
      )
    }

    const device = openedDevices.get(this.serial)
    if (device) {
      device.channels.delete(this.channel)
      if (device.channels.size === 0) {
        native.disconnect(device.handle)
        openedDevices.delete(this.serial)
      }
    }
    this.log.close()
    this._close()
    releaseLibrary()
  }
}
