import { describe, expect, it } from 'vitest'
import { CAN_ID_TYPE, CanMsgType } from '../../src/main/share/can'
import {
  decodeTosunFrame,
  encodeTosunFrame,
  getTosunDataLength,
  getTosunDlc,
  normalizeTosunPayload,
  TOSUN_FD_PROPERTY_BRS,
  TOSUN_FD_PROPERTY_EDL,
  TOSUN_FD_PROPERTY_ESI,
  TOSUN_PROPERTY_EXTENDED,
  TOSUN_PROPERTY_REMOTE,
  TOSUN_PROPERTY_TX
} from '../../src/main/docan/tosun/frame'

const classic: CanMsgType = {
  idType: CAN_ID_TYPE.STANDARD,
  brs: false,
  canfd: false,
  remote: false
}

describe('TOSUN frame helpers', () => {
  it('maps classic and CAN FD DLC values', () => {
    expect(getTosunDataLength(8, false)).toBe(8)
    expect(getTosunDataLength(15, false)).toBe(8)
    expect(getTosunDataLength(9, true)).toBe(12)
    expect(getTosunDataLength(15, true)).toBe(64)
    expect(getTosunDlc(8, false)).toBe(8)
    expect(getTosunDlc(48, true)).toBe(14)
    expect(() => getTosunDlc(9, false)).toThrow()
    expect(() => getTosunDlc(10, true)).toThrow()
  })

  it('encodes an extended classic CAN frame', () => {
    const frame = encodeTosunFrame(
      1,
      0x18ff50e5,
      {
        ...classic,
        idType: CAN_ID_TYPE.EXTENDED,
        remote: true
      },
      Buffer.from([1, 2, 3])
    )

    expect(frame.channel).toBe(1)
    expect(frame.id).toBe(0x18ff50e5)
    expect(frame.dlc).toBe(3)
    expect(frame.properties).toBe(
      TOSUN_PROPERTY_TX | TOSUN_PROPERTY_REMOTE | TOSUN_PROPERTY_EXTENDED
    )
    expect(frame.fdProperties).toBeUndefined()
  })

  it('pads arbitrary CAN FD payload lengths to a valid DLC length', () => {
    expect(normalizeTosunPayload(Buffer.alloc(9), true)).toHaveLength(12)
    expect(normalizeTosunPayload(Buffer.alloc(63), true)).toHaveLength(64)
    expect(normalizeTosunPayload(Buffer.alloc(9), false)).toHaveLength(9)
  })

  it('encodes and decodes a CAN FD frame with BRS and ESI', () => {
    const data = Buffer.alloc(64, 0x5a)
    const encoded = encodeTosunFrame(
      0,
      0x7e8,
      {
        ...classic,
        canfd: true,
        brs: true,
        esi: true
      },
      data
    )

    expect(encoded.dlc).toBe(15)
    expect(encoded.fdProperties).toBe(
      TOSUN_FD_PROPERTY_EDL | TOSUN_FD_PROPERTY_BRS | TOSUN_FD_PROPERTY_ESI
    )

    const decoded = decodeTosunFrame({
      ...encoded,
      properties: 0,
      timestamp: 123456
    })
    expect(decoded.direction).toBe('IN')
    expect(decoded.ts).toBe(123456)
    expect(decoded.data).toEqual(data)
    expect(decoded.msgType).toEqual({
      idType: CAN_ID_TYPE.STANDARD,
      brs: true,
      canfd: true,
      remote: false,
      esi: true
    })
  })

  it('preserves a classic CAN DLC larger than the payload', () => {
    const decoded = decodeTosunFrame({
      channel: 0,
      properties: 0,
      dlc: 15,
      id: 0x123,
      timestamp: 1,
      data: Buffer.alloc(8, 0xff)
    })

    expect(decoded.dlc).toBe(15)
    expect(decoded.data).toHaveLength(8)
    expect(decoded.msgType.canfd).toBe(false)
  })

  it('rejects invalid identifiers and payload lengths', () => {
    expect(() => encodeTosunFrame(0, 0x800, classic, Buffer.alloc(1))).toThrow()
    expect(() => encodeTosunFrame(0, 1, classic, Buffer.alloc(9))).toThrow()
    expect(encodeTosunFrame(0, 1, { ...classic, canfd: true }, Buffer.alloc(63)).dlc).toBe(15)
    expect(() => encodeTosunFrame(0, 1, { ...classic, canfd: true }, Buffer.alloc(65))).toThrow()
  })
})
