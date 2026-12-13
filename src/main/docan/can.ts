import { UdsDevice } from '../share/uds'
import dllLib from '../../../resources/lib/zlgcan.dll?asset&asarUnpack'
import path from 'path'
import { SIMULATE_CAN } from './simulate'
import { CanBaseInfo, CanDevice } from '../share/can'
import { CanBase } from './base'
import { SLCAN_CAN } from './slcan'
import { RENODE_CAN } from './renode'
import { CANSUB_CAN } from './cansub'

type CanVendorClass = {
  new (info: CanBaseInfo): CanBase
  loadDllPath(path: string): void
  getLibVersion(): string
  getValidDevices(): CanDevice[]
  unloadDll?(): void
}

const libPath = path.dirname(dllLib)
const vendorClasses = new Map<string, CanVendorClass>()
const nativeVendors = new Set(['peak', 'zlg', 'kvaser', 'toomoss', 'vector', 'candle', 'tosun'])

async function loadCanVendor(vendor: string): Promise<CanVendorClass> {
  const cached = vendorClasses.get(vendor)
  if (cached) {
    return cached
  }

  let vendorClass: CanVendorClass
  if (vendor === 'peak') {
    vendorClass = (await import('./peak')).PEAK_TP
  } else if (vendor === 'zlg') {
    vendorClass = (await import('./zlg')).ZLG_CAN
  } else if (vendor === 'kvaser') {
    vendorClass = (await import('./kvaser')).KVASER_CAN
  } else if (vendor === 'toomoss') {
    vendorClass = (await import('./toomoss')).TOOMOSS_CAN
  } else if (vendor === 'vector') {
    vendorClass = (await import('./vector')).VECTOR_CAN
  } else if (vendor === 'candle') {
    vendorClass = (await import('./candle')).Candle_CAN
  } else if (vendor === 'tosun') {
    vendorClass = (await import('./tosun')).TOSUN_CAN
  } else {
    throw new Error(`Unsupported native CAN vendor: ${vendor}`)
  }

  vendorClass.loadDllPath(libPath)
  vendorClasses.set(vendor, vendorClass)
  return vendorClass
}

export async function openCanDevice(canDevice: CanBaseInfo) {
  let canBase: CanBase | undefined

  if (nativeVendors.has(canDevice.vendor)) {
    canBase = new (await loadCanVendor(canDevice.vendor))(canDevice)
  } else if (canDevice.vendor == 'simulate') {
    canBase = new SIMULATE_CAN(canDevice)
  } else if (canDevice.vendor == 'slcan') {
    canBase = new SLCAN_CAN(canDevice)
  } else if (canDevice.vendor == 'renode') {
    canBase = new RENODE_CAN(canDevice)
  } else if (canDevice.vendor == 'cansub') {
    canBase = new CANSUB_CAN(canDevice)
  }

  return canBase
}

export function getCanVersion(vendor: string) {
  vendor = vendor.toUpperCase()
  if (vendor === 'TOSUN') {
    return 'TSCAN API'
  } else if (nativeVendors.has(vendor.toLowerCase())) {
    return 'Lazy loaded'
  } else if (vendor === 'SIMULATE') {
    return SIMULATE_CAN.getLibVersion()
  } else if (vendor === 'SLCAN') {
    return SLCAN_CAN.getLibVersion()
  } else if (vendor === 'RENODE') {
    return RENODE_CAN.getLibVersion()
  } else if (vendor === 'CANSUB') {
    return CANSUB_CAN.getLibVersion()
  } else {
    return 'Not supported'
  }
}

export async function getCanDevices(vendor: string) {
  vendor = vendor.toUpperCase()
  if (nativeVendors.has(vendor.toLowerCase())) {
    return (await loadCanVendor(vendor.toLowerCase())).getValidDevices()
  } else if (vendor === 'SIMULATE') {
    return SIMULATE_CAN.getValidDevices()
  } else if (vendor === 'SLCAN') {
    return SLCAN_CAN.getValidDevices()
  } else if (vendor === 'RENODE') {
    return RENODE_CAN.getValidDevices()
  } else if (vendor === 'CANSUB') {
    return CANSUB_CAN.getValidDevices()
  } else {
    return []
  }
}

export function canClean() {
  vendorClasses.get('kvaser')?.unloadDll?.()
}
