#include <napi.h>

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#endif

#pragma pack(push, 1)
struct TLIBCAN {
  uint8_t FIdxChn;
  uint8_t FProperties;
  uint8_t FDLC;
  uint8_t FReserved;
  int32_t FIdentifier;
  int64_t FTimeUs;
  uint8_t FData[8];
};

struct TLIBCANFD {
  uint8_t FIdxChn;
  uint8_t FProperties;
  uint8_t FDLC;
  uint8_t FFDProperties;
  int32_t FIdentifier;
  uint64_t FTimeUs;
  uint8_t FData[64];
};
#pragma pack(pop)

using InitializeFn = void (*)(bool, bool, bool);
using FinalizeFn = void (*)();
using ScanDevicesFn = int32_t (*)(int32_t*);
using GetDeviceInfoFn = int32_t (*)(uint32_t, char**, char**, char**);
using ConnectFn = int32_t (*)(const char*, size_t*);
using DisconnectFn = int32_t (*)(size_t);
using GetCanChannelCountFn = int32_t (*)(size_t, int32_t*, bool*);
using ConfigCanFn = int32_t (*)(size_t, int32_t, double, bool);
using ConfigCanFdFn = int32_t (*)(size_t, int32_t, double, double, int32_t, int32_t, bool);
using TransmitCanFn = int32_t (*)(size_t, TLIBCAN*);
using TransmitCanFdFn = int32_t (*)(size_t, TLIBCANFD*);
using ReceiveCanFn = int32_t (*)(size_t, TLIBCAN*, int32_t*, int32_t, int32_t);
using ReceiveCanFdFn = int32_t (*)(size_t, TLIBCANFD*, int32_t*, int32_t, int32_t);
using ClearCanFn = int32_t (*)(size_t, int32_t);
using GetErrorDescriptionFn = int32_t (*)(uint32_t, char**);

class TscanLibrary {
 public:
  bool Load(const std::string& path, std::string& error) {
    Unload();
#ifdef _WIN32
    int length = MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, nullptr, 0);
    std::wstring widePath(static_cast<size_t>(length), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, widePath.data(), length);
    module_ = LoadLibraryExW(widePath.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
    if (module_ == nullptr) {
      error = "LoadLibraryExW failed with error " + std::to_string(GetLastError());
      return false;
    }
#else
    module_ = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
    if (module_ == nullptr) {
      const char* dlError = dlerror();
      error = dlError == nullptr ? "dlopen failed" : dlError;
      return false;
    }
#endif

#define LOAD_SYMBOL(name)                                                    \
  do {                                                                       \
    name##_ = reinterpret_cast<decltype(name##_)>(FindSymbol(#name));        \
    if (name##_ == nullptr) {                                                \
      error = std::string("Missing TSCAN symbol: ") + #name;                 \
      Unload();                                                              \
      return false;                                                          \
    }                                                                        \
  } while (0)

    LOAD_SYMBOL(initialize_lib_tscan);
    LOAD_SYMBOL(finalize_lib_tscan);
    LOAD_SYMBOL(tscan_scan_devices);
    LOAD_SYMBOL(tscan_get_device_info);
    LOAD_SYMBOL(tscan_connect);
    LOAD_SYMBOL(tscan_disconnect_by_handle);
    LOAD_SYMBOL(tscan_get_can_channel_count);
    LOAD_SYMBOL(tscan_config_can_by_baudrate);
    LOAD_SYMBOL(tscan_config_canfd_by_baudrate);
    LOAD_SYMBOL(tscan_transmit_can_async);
    LOAD_SYMBOL(tscan_transmit_canfd_async);
    LOAD_SYMBOL(tsfifo_receive_can_msgs);
    LOAD_SYMBOL(tsfifo_receive_canfd_msgs);
    LOAD_SYMBOL(tsfifo_clear_can_receive_buffers);
    LOAD_SYMBOL(tsfifo_clear_canfd_receive_buffers);
    LOAD_SYMBOL(tscan_get_error_description);
#undef LOAD_SYMBOL
    return true;
  }

  void Unload() {
    if (module_ == nullptr) {
      return;
    }
#ifdef _WIN32
    FreeLibrary(module_);
#else
    dlclose(module_);
#endif
    module_ = nullptr;
  }

  bool loaded() const { return module_ != nullptr; }

  InitializeFn initialize_lib_tscan_ = nullptr;
  FinalizeFn finalize_lib_tscan_ = nullptr;
  ScanDevicesFn tscan_scan_devices_ = nullptr;
  GetDeviceInfoFn tscan_get_device_info_ = nullptr;
  ConnectFn tscan_connect_ = nullptr;
  DisconnectFn tscan_disconnect_by_handle_ = nullptr;
  GetCanChannelCountFn tscan_get_can_channel_count_ = nullptr;
  ConfigCanFn tscan_config_can_by_baudrate_ = nullptr;
  ConfigCanFdFn tscan_config_canfd_by_baudrate_ = nullptr;
  TransmitCanFn tscan_transmit_can_async_ = nullptr;
  TransmitCanFdFn tscan_transmit_canfd_async_ = nullptr;
  ReceiveCanFn tsfifo_receive_can_msgs_ = nullptr;
  ReceiveCanFdFn tsfifo_receive_canfd_msgs_ = nullptr;
  ClearCanFn tsfifo_clear_can_receive_buffers_ = nullptr;
  ClearCanFn tsfifo_clear_canfd_receive_buffers_ = nullptr;
  GetErrorDescriptionFn tscan_get_error_description_ = nullptr;

 private:
  void* FindSymbol(const char* name) {
#ifdef _WIN32
    return reinterpret_cast<void*>(GetProcAddress(module_, name));
#else
    return dlsym(module_, name);
#endif
  }

#ifdef _WIN32
  HMODULE module_ = nullptr;
#else
  void* module_ = nullptr;
#endif
};

TscanLibrary library;

Napi::Value Undefined(Napi::Env env) { return env.Undefined(); }

Napi::Value LoadTscanLibrary(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() != 1 || !info[0].IsString()) {
    Napi::TypeError::New(env, "loadLibrary(path) expects a string").ThrowAsJavaScriptException();
    return Undefined(env);
  }
  std::string error;
  if (!library.Load(info[0].As<Napi::String>().Utf8Value(), error)) {
    Napi::Error::New(env, error).ThrowAsJavaScriptException();
  }
  return Undefined(env);
}

Napi::Value Initialize(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (!library.loaded()) {
    Napi::Error::New(env, "TSCAN library is not loaded").ThrowAsJavaScriptException();
    return Undefined(env);
  }
  library.initialize_lib_tscan_(info[0].As<Napi::Boolean>().Value(),
                                info[1].As<Napi::Boolean>().Value(),
                                info[2].As<Napi::Boolean>().Value());
  return Undefined(env);
}

Napi::Value Finalize(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (library.loaded()) {
    library.finalize_lib_tscan_();
  }
  return Undefined(env);
}

Napi::Value ScanDevices(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  int32_t count = 0;
  int32_t code = library.tscan_scan_devices_(&count);
  Napi::Object result = Napi::Object::New(env);
  result.Set("code", Napi::Number::New(env, code));
  result.Set("count", Napi::Number::New(env, count));
  return result;
}

Napi::Value GetDeviceInfo(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  uint32_t index = info[0].As<Napi::Number>().Uint32Value();
  char* manufacturer = nullptr;
  char* product = nullptr;
  char* serial = nullptr;
  int32_t code = library.tscan_get_device_info_(index, &manufacturer, &product, &serial);
  Napi::Object result = Napi::Object::New(env);
  result.Set("code", Napi::Number::New(env, code));
  result.Set("manufacturer", Napi::String::New(env, manufacturer == nullptr ? "" : manufacturer));
  result.Set("product", Napi::String::New(env, product == nullptr ? "" : product));
  result.Set("serial", Napi::String::New(env, serial == nullptr ? "" : serial));
  return result;
}

Napi::Value Connect(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::string serial = info[0].As<Napi::String>().Utf8Value();
  size_t handle = 0;
  int32_t code = library.tscan_connect_(serial.c_str(), &handle);
  Napi::Object result = Napi::Object::New(env);
  result.Set("code", Napi::Number::New(env, code));
  result.Set("handle", Napi::Number::New(env, static_cast<double>(handle)));
  return result;
}

Napi::Value Disconnect(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  return Napi::Number::New(env, library.tscan_disconnect_by_handle_(handle));
}

Napi::Value GetCanChannelCount(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  int32_t count = 0;
  bool fdSupported = false;
  int32_t code = library.tscan_get_can_channel_count_(handle, &count, &fdSupported);
  Napi::Object result = Napi::Object::New(env);
  result.Set("code", Napi::Number::New(env, code));
  result.Set("count", Napi::Number::New(env, count));
  result.Set("fdSupported", Napi::Boolean::New(env, fdSupported));
  return result;
}

Napi::Value ConfigureCan(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  int32_t channel = info[1].As<Napi::Number>().Int32Value();
  double rateKbps = info[2].As<Napi::Number>().DoubleValue();
  bool termination120 = info[3].As<Napi::Boolean>().Value();
  return Napi::Number::New(
      env, library.tscan_config_can_by_baudrate_(handle, channel, rateKbps, termination120));
}

Napi::Value ConfigureCanFd(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  int32_t channel = info[1].As<Napi::Number>().Int32Value();
  double arbitrationKbps = info[2].As<Napi::Number>().DoubleValue();
  double dataKbps = info[3].As<Napi::Number>().DoubleValue();
  int32_t controllerType = info[4].As<Napi::Number>().Int32Value();
  int32_t controllerMode = info[5].As<Napi::Number>().Int32Value();
  bool termination120 = info[6].As<Napi::Boolean>().Value();
  return Napi::Number::New(
      env, library.tscan_config_canfd_by_baudrate_(handle, channel, arbitrationKbps, dataKbps,
                                                   controllerType, controllerMode,
                                                   termination120));
}

void SetFdProperties(TLIBCAN&, uint8_t) {}

void SetFdProperties(TLIBCANFD& frame, uint8_t properties) {
  frame.FFDProperties = properties;
}

template <typename Frame>
void ReadFrame(const Napi::CallbackInfo& info, Frame& frame, size_t dataCapacity) {
  Napi::Object value = info[1].As<Napi::Object>();
  frame.FIdxChn = value.Get("channel").As<Napi::Number>().Uint32Value();
  frame.FProperties = value.Get("properties").As<Napi::Number>().Uint32Value();
  frame.FDLC = value.Get("dlc").As<Napi::Number>().Uint32Value();
  frame.FIdentifier = value.Get("id").As<Napi::Number>().Int32Value();
  if (value.Has("fdProperties")) {
    SetFdProperties(frame, value.Get("fdProperties").As<Napi::Number>().Uint32Value());
  }
  Napi::Buffer<uint8_t> data = value.Get("data").As<Napi::Buffer<uint8_t>>();
  size_t length = data.Length() < dataCapacity ? data.Length() : dataCapacity;
  std::memcpy(frame.FData, data.Data(), length);
}

Napi::Value TransmitCan(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  TLIBCAN frame = {};
  ReadFrame(info, frame, sizeof(frame.FData));
  return Napi::Number::New(env, library.tscan_transmit_can_async_(handle, &frame));
}

Napi::Value TransmitCanFd(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  TLIBCANFD frame = {};
  ReadFrame(info, frame, sizeof(frame.FData));
  return Napi::Number::New(env, library.tscan_transmit_canfd_async_(handle, &frame));
}

Napi::Object CanFrameToObject(Napi::Env env, const TLIBCAN& frame) {
  Napi::Object value = Napi::Object::New(env);
  value.Set("channel", Napi::Number::New(env, frame.FIdxChn));
  value.Set("properties", Napi::Number::New(env, frame.FProperties));
  value.Set("dlc", Napi::Number::New(env, frame.FDLC));
  value.Set("id", Napi::Number::New(env, frame.FIdentifier));
  value.Set("timestamp", Napi::Number::New(env, static_cast<double>(frame.FTimeUs)));
  value.Set("data", Napi::Buffer<uint8_t>::Copy(env, frame.FData, sizeof(frame.FData)));
  return value;
}

Napi::Object CanFdFrameToObject(Napi::Env env, const TLIBCANFD& frame) {
  Napi::Object value = Napi::Object::New(env);
  value.Set("channel", Napi::Number::New(env, frame.FIdxChn));
  value.Set("properties", Napi::Number::New(env, frame.FProperties));
  value.Set("dlc", Napi::Number::New(env, frame.FDLC));
  value.Set("fdProperties", Napi::Number::New(env, frame.FFDProperties));
  value.Set("id", Napi::Number::New(env, frame.FIdentifier));
  value.Set("timestamp", Napi::Number::New(env, static_cast<double>(frame.FTimeUs)));
  value.Set("data", Napi::Buffer<uint8_t>::Copy(env, frame.FData, sizeof(frame.FData)));
  return value;
}

Napi::Value ReceiveCan(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  int32_t channel = info[1].As<Napi::Number>().Int32Value();
  int32_t maxCount = info[2].As<Napi::Number>().Int32Value();
  int32_t includeTx = info[3].As<Napi::Boolean>().Value() ? 1 : 0;
  std::vector<TLIBCAN> frames(static_cast<size_t>(maxCount));
  int32_t count = maxCount;
  int32_t code = library.tsfifo_receive_can_msgs_(handle, frames.data(), &count, channel, includeTx);
  Napi::Object result = Napi::Object::New(env);
  result.Set("code", Napi::Number::New(env, code));
  Napi::Array values = Napi::Array::New(env, count < 0 ? 0 : count);
  for (int32_t index = 0; index < count; ++index) {
    values.Set(index, CanFrameToObject(env, frames[static_cast<size_t>(index)]));
  }
  result.Set("frames", values);
  return result;
}

Napi::Value ReceiveCanFd(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  int32_t channel = info[1].As<Napi::Number>().Int32Value();
  int32_t maxCount = info[2].As<Napi::Number>().Int32Value();
  int32_t includeTx = info[3].As<Napi::Boolean>().Value() ? 1 : 0;
  std::vector<TLIBCANFD> frames(static_cast<size_t>(maxCount));
  int32_t count = maxCount;
  int32_t code =
      library.tsfifo_receive_canfd_msgs_(handle, frames.data(), &count, channel, includeTx);
  Napi::Object result = Napi::Object::New(env);
  result.Set("code", Napi::Number::New(env, code));
  Napi::Array values = Napi::Array::New(env, count < 0 ? 0 : count);
  for (int32_t index = 0; index < count; ++index) {
    values.Set(index, CanFdFrameToObject(env, frames[static_cast<size_t>(index)]));
  }
  result.Set("frames", values);
  return result;
}

Napi::Value ClearCan(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  int32_t channel = info[1].As<Napi::Number>().Int32Value();
  return Napi::Number::New(env, library.tsfifo_clear_can_receive_buffers_(handle, channel));
}

Napi::Value ClearCanFd(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  size_t handle = static_cast<size_t>(info[0].As<Napi::Number>().DoubleValue());
  int32_t channel = info[1].As<Napi::Number>().Int32Value();
  return Napi::Number::New(env, library.tsfifo_clear_canfd_receive_buffers_(handle, channel));
}

Napi::Value GetErrorDescription(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  uint32_t code = info[0].As<Napi::Number>().Uint32Value();
  char* description = nullptr;
  int32_t resultCode = library.tscan_get_error_description_(code, &description);
  Napi::Object result = Napi::Object::New(env);
  result.Set("code", Napi::Number::New(env, resultCode));
  result.Set("description", Napi::String::New(env, description == nullptr ? "" : description));
  return result;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("loadLibrary", Napi::Function::New(env, LoadTscanLibrary));
  exports.Set("initialize", Napi::Function::New(env, Initialize));
  exports.Set("finalize", Napi::Function::New(env, Finalize));
  exports.Set("scanDevices", Napi::Function::New(env, ScanDevices));
  exports.Set("getDeviceInfo", Napi::Function::New(env, GetDeviceInfo));
  exports.Set("connect", Napi::Function::New(env, Connect));
  exports.Set("disconnect", Napi::Function::New(env, Disconnect));
  exports.Set("getCanChannelCount", Napi::Function::New(env, GetCanChannelCount));
  exports.Set("configureCan", Napi::Function::New(env, ConfigureCan));
  exports.Set("configureCanFd", Napi::Function::New(env, ConfigureCanFd));
  exports.Set("transmitCan", Napi::Function::New(env, TransmitCan));
  exports.Set("transmitCanFd", Napi::Function::New(env, TransmitCanFd));
  exports.Set("receiveCan", Napi::Function::New(env, ReceiveCan));
  exports.Set("receiveCanFd", Napi::Function::New(env, ReceiveCanFd));
  exports.Set("clearCan", Napi::Function::New(env, ClearCan));
  exports.Set("clearCanFd", Napi::Function::New(env, ClearCanFd));
  exports.Set("getErrorDescription", Napi::Function::New(env, GetErrorDescription));
  return exports;
}

NODE_API_MODULE(tosun, Init)
