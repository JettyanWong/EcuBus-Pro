import { CAN_ID_TYPE, CanMsgType } from '../../share/can'

export const TOSUN_PROPERTY_TX = 0x01
export const TOSUN_PROPERTY_REMOTE = 0x02
export const TOSUN_PROPERTY_EXTENDED = 0x04
export const TOSUN_PROPERTY_ERROR = 0x80

export const TOSUN_FD_PROPERTY_EDL = 0x01
export const TOSUN_FD_PROPERTY_BRS = 0x02
export const TOSUN_FD_PROPERTY_ESI = 0x04

const FD_DLC_LENGTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64]

export interface TosunNativeFrame {
  channel: number
  properties: number
  dlc: number
  fdProperties?: number
  id: number
  timestamp?: number
  data: Buffer
}

export function getTosunDataLength(dlc: number, canfd: boolean): number {
  if (!Number.isInteger(dlc) || dlc < 0 || dlc > 15) {
    return 0
  }
  if (!canfd) {
    return Math.min(dlc, 8)
  }
  return FD_DLC_LENGTHS[dlc]
}

export function getTosunDlc(length: number, canfd: boolean): number {
  if (!Number.isInteger(length) || length < 0) {
    throw new Error(`Invalid CAN data length: ${length}`)
  }
  if (!canfd) {
    if (length > 8) {
      throw new Error(`Classic CAN data length must not exceed 8 bytes, got ${length}`)
    }
    return length
  }
  const dlc = FD_DLC_LENGTHS.indexOf(length)
  if (dlc < 0) {
    throw new Error(`CAN FD data length must be a valid DLC length, got ${length}`)
  }
  return dlc
}

export function normalizeTosunPayload(data: Buffer, canfd: boolean): Buffer {
  if (!canfd || data.length <= 8) {
    return Buffer.from(data)
  }
  if (data.length > 64) {
    throw new Error(`CAN FD data length must not exceed 64 bytes, got ${data.length}`)
  }
  const paddedLength = FD_DLC_LENGTHS.find((length) => length >= data.length)
  if (paddedLength == undefined) {
    throw new Error(`Invalid CAN FD data length: ${data.length}`)
  }
  return Buffer.concat([data, Buffer.alloc(paddedLength - data.length)])
}

export function encodeTosunFrame(
  channel: number,
  id: number,
  msgType: CanMsgType,
  data: Buffer
): TosunNativeFrame {
  const maxLength = msgType.canfd ? 64 : 8
  if (data.length > maxLength) {
    throw new Error(`CAN data length must not exceed ${maxLength} bytes, got ${data.length}`)
  }
  const maxId = msgType.idType === CAN_ID_TYPE.EXTENDED ? 0x1fffffff : 0x7ff
  if (!Number.isInteger(id) || id < 0 || id > maxId) {
    throw new Error(`Invalid CAN identifier: ${id}`)
  }

  let properties = TOSUN_PROPERTY_TX
  if (msgType.remote) {
    properties |= TOSUN_PROPERTY_REMOTE
  }
  if (msgType.idType === CAN_ID_TYPE.EXTENDED) {
    properties |= TOSUN_PROPERTY_EXTENDED
  }

  const payload = normalizeTosunPayload(data, msgType.canfd)
  const frame: TosunNativeFrame = {
    channel,
    properties,
    dlc: getTosunDlc(payload.length, msgType.canfd),
    id,
    data: payload
  }
  if (msgType.canfd) {
    let fdProperties = TOSUN_FD_PROPERTY_EDL
    if (msgType.brs) {
      fdProperties |= TOSUN_FD_PROPERTY_BRS
    }
    if (msgType.esi) {
      fdProperties |= TOSUN_FD_PROPERTY_ESI
    }
    frame.fdProperties = fdProperties
  }
  return frame
}

export function decodeTosunFrame(frame: TosunNativeFrame): {
  id: number
  data: Buffer
  dlc: number
  ts: number
  msgType: CanMsgType
  direction: 'IN' | 'OUT'
  error: boolean
} {
  const properties = frame.properties
  const fdProperties = frame.fdProperties ?? 0
  const canfd = (fdProperties & TOSUN_FD_PROPERTY_EDL) !== 0
  const dataLength = getTosunDataLength(frame.dlc, canfd)
  return {
    id: frame.id,
    data: Buffer.from(frame.data.subarray(0, dataLength)),
    dlc: frame.dlc,
    ts: frame.timestamp ?? 0,
    msgType: {
      idType:
        (properties & TOSUN_PROPERTY_EXTENDED) !== 0 ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
      brs: canfd && (fdProperties & TOSUN_FD_PROPERTY_BRS) !== 0,
      canfd,
      remote: (properties & TOSUN_PROPERTY_REMOTE) !== 0,
      esi: canfd && (fdProperties & TOSUN_FD_PROPERTY_ESI) !== 0
    },
    direction: (properties & TOSUN_PROPERTY_TX) !== 0 ? 'OUT' : 'IN',
    error: (properties & TOSUN_PROPERTY_ERROR) !== 0
  }
}
