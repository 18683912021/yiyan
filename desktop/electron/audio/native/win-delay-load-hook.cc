// MinGW counterpart of node-gyp's win_delay_load_hook.cc. Electron exports
// Node-API from the running executable, whose installed name is not node.exe.
#include <windows.h>
#include <delayimp.h>
#include <cstring>
static FARPROC WINAPI resolveHost(unsigned event, DelayLoadInfo* info) {
  if (event != dliNotePreLoadLibrary || _stricmp(info->szDll, "node.exe") != 0)
    return nullptr;
  return reinterpret_cast<FARPROC>(GetModuleHandleW(nullptr));
}
extern "C" { PfnDliHook __pfnDliNotifyHook2 = resolveHost; }
