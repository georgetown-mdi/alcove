// alcove.exe, the native Windows install's launcher: the counterpart of the
// image's docker-entrypoint.sh. `alcove serve ...` runs the console server
// bundle and any other argument vector runs the CLI bundle with --expose-gc,
// both under the image's heap ceiling, which goes into NODE_OPTIONS ahead of
// any the caller has. It finds node.exe and the app tree relative to its own
// path, in the install layout docs/notes/native-install.md states. `alcove
// --choose-folder <folder>`, which the console server runs, shows Windows'
// folder dialog instead of running either (ChooseFolder).

#define WIN32_LEAN_AND_MEAN
#include <stdlib.h>
#include <wchar.h>
#include <windows.h>
#include <objbase.h>
#pragma warning(push, 3)
#include <shobjidl.h>
#pragma warning(pop)

// apps/cli/test/unit/psiMemoryBudget.test.ts holds this equal to the value
// docker-entrypoint.sh sets.
static const wchar_t kHeapCeilingOption[] = L"--max-old-space-size=19075";

static const wchar_t kNodeRelativePath[] = L"\\node\\node.exe";
static const wchar_t kCliRelativePath[] = L"\\app\\apps\\cli\\dist\\index.js";
static const wchar_t kServerRelativePath[] =
    L"\\app\\apps\\console\\dist\\console-server\\main.mjs";

// apps/console/src/server/nativeWorkingFolder.ts passes this option.
static const wchar_t kChooseFolderOption[] = L"--choose-folder";

// The launcher's own exit codes, as docs/WHEN_A_RUN_FAILS.md, Exit codes,
// defines them: invalid caller input (do not retry unchanged), an availability
// failure (retry) and an internal fault, here an install that is incomplete,
// damaged or blocked (do not retry).
enum {
  kInvalidInputExitCode = 64,
  kUnavailableExitCode = 69,
  kInternalFaultExitCode = 70
};

#ifndef ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION
#define ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION 4551L
#endif

// The longest command line CreateProcessW accepts, its terminator included,
// and the longest path GetModuleFileNameW returns.
static const size_t kMaxCommandLineLength = 32767;
static const DWORD kMaxPathLength = 32767;

typedef struct {
  wchar_t *text;
  size_t length;
  size_t capacity;
} WideBuffer;

// Writes text to handle as UTF-8, with WideCharToMultiByte's flags.
static BOOL WriteUtf8(HANDLE handle, const wchar_t *text, DWORD flags) {
  int length = (int)wcslen(text);
  int bytes =
      WideCharToMultiByte(CP_UTF8, flags, text, length, NULL, 0, NULL, NULL);
  if (bytes <= 0) return FALSE;
  char *utf8 = (char *)malloc((size_t)bytes);
  if (utf8 == NULL) return FALSE;
  WideCharToMultiByte(CP_UTF8, flags, text, length, utf8, bytes, NULL, NULL);
  DWORD written = 0;
  BOOL succeeded = WriteFile(handle, utf8, (DWORD)bytes, &written, NULL) &&
                   written == (DWORD)bytes;
  free(utf8);
  return succeeded;
}

static void WriteError(const wchar_t *message) {
  HANDLE error_handle = GetStdHandle(STD_ERROR_HANDLE);
  if (error_handle == NULL || error_handle == INVALID_HANDLE_VALUE) return;
  DWORD length = (DWORD)wcslen(message);
  DWORD written = 0;
  DWORD mode = 0;
  if (GetConsoleMode(error_handle, &mode)) {
    WriteConsoleW(error_handle, message, length, &written, NULL);
    return;
  }
  WriteUtf8(error_handle, message, 0);
}

// Whether this process runs `alcove serve` in a console window of its own,
// which closes with it: the Start-menu entry opens one.
static BOOL closes_its_window = FALSE;

// Whether Ctrl+C, Ctrl+Break or the close of the window reached this process.
static volatile LONG interrupted = FALSE;

static UINT held_exit_code = 0;

// Whether this is the only process on its console window, read before Node.js
// joins it. With its input or output piped or in a file, nobody answers at the
// window.
static BOOL HasWindowOfItsOwn(void) {
  static const DWORD kStandardHandles[] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
                                           STD_ERROR_HANDLE};
  for (size_t i = 0; i < 3; ++i) {
    DWORD mode = 0;
    if (!GetConsoleMode(GetStdHandle(kStandardHandles[i]), &mode)) return FALSE;
  }
  DWORD processes[2];
  return GetConsoleProcessList(processes, 2) == 1;
}

static BOOL WINAPI EndHeldWindow(DWORD event) {
  (void)event;
  TerminateProcess(GetCurrentProcess(), held_exit_code);
  return TRUE;
}

// Keeps a window that closes with this process open until Enter is pressed, so
// that what a failed `alcove serve` wrote in it can be read.
static void HoldWindow(UINT exit_code) {
  if (!closes_its_window || interrupted) return;
  held_exit_code = exit_code;
  SetConsoleCtrlHandler(EndHeldWindow, TRUE);
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  // What was typed before the line below is no answer to it.
  FlushConsoleInputBuffer(input);
  WriteError(L"Press Enter to close this window.\r\n");
  wchar_t character = L'\0';
  DWORD count = 0;
  ReadConsoleW(input, &character, 1, &count, NULL);
}

static __declspec(noreturn) void Fail(UINT exit_code, const wchar_t *message) {
  WriteError(message);
  HoldWindow(exit_code);
  ExitProcess(exit_code);
}

static __declspec(noreturn) void FailOutOfMemory(void) {
  Fail(
      kUnavailableExitCode,
      L"alcove: there is not enough memory to start. Close other programs "
      L"and run the command again.\r\n");
}

static void Reserve(WideBuffer *buffer, size_t extra) {
  size_t needed = buffer->length + extra + 1;
  if (needed <= buffer->capacity) return;
  size_t capacity = buffer->capacity == 0 ? 256 : buffer->capacity;
  while (capacity < needed) capacity *= 2;
  wchar_t *text =
      (wchar_t *)realloc(buffer->text, capacity * sizeof(wchar_t));
  if (text == NULL) FailOutOfMemory();
  buffer->text = text;
  buffer->capacity = capacity;
}

static void AppendRepeated(WideBuffer *buffer, wchar_t character,
                           size_t count) {
  Reserve(buffer, count);
  for (size_t i = 0; i < count; ++i) {
    buffer->text[buffer->length++] = character;
  }
  buffer->text[buffer->length] = L'\0';
}

static void AppendText(WideBuffer *buffer, const wchar_t *text) {
  size_t length = wcslen(text);
  Reserve(buffer, length);
  wmemcpy(buffer->text + buffer->length, text, length);
  buffer->length += length;
  buffer->text[buffer->length] = L'\0';
}

// Appends one argument so that the Microsoft C runtime's argument splitting
// gives it back unchanged: a run of backslashes is literal unless a double
// quote follows it, and then each backslash is doubled and the quote escaped.
static void AppendQuotedArgument(WideBuffer *buffer, const wchar_t *argument) {
  if (argument[0] != L'\0' && wcspbrk(argument, L" \t\n\v\"") == NULL) {
    AppendText(buffer, argument);
    return;
  }
  AppendRepeated(buffer, L'"', 1);
  for (const wchar_t *cursor = argument;; ++cursor) {
    size_t backslashes = 0;
    while (*cursor == L'\\') {
      ++cursor;
      ++backslashes;
    }
    if (*cursor == L'\0') {
      AppendRepeated(buffer, L'\\', backslashes * 2);
      break;
    }
    if (*cursor == L'"') {
      AppendRepeated(buffer, L'\\', backslashes * 2 + 1);
    } else {
      AppendRepeated(buffer, L'\\', backslashes);
    }
    AppendRepeated(buffer, *cursor, 1);
  }
  AppendRepeated(buffer, L'"', 1);
}

// Writes "alcove: <what>: <the system's message for error>. <next_step>".
static __declspec(noreturn) void FailWithSystemError(
    UINT exit_code, const wchar_t *what, DWORD error,
    const wchar_t *next_step) {
  WideBuffer message = {0};
  AppendText(&message, L"alcove: ");
  AppendText(&message, what);
  wchar_t *system_message = NULL;
  DWORD length = FormatMessageW(
      FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM |
          FORMAT_MESSAGE_IGNORE_INSERTS,
      NULL, error, 0, (LPWSTR)&system_message, 0, NULL);
  while (length > 0 && (system_message[length - 1] == L'\r' ||
                        system_message[length - 1] == L'\n' ||
                        system_message[length - 1] == L' ' ||
                        system_message[length - 1] == L'.')) {
    system_message[--length] = L'\0';
  }
  if (length > 0) {
    AppendText(&message, L": ");
    AppendText(&message, system_message);
  }
  if (system_message != NULL) LocalFree(system_message);
  AppendText(&message, L". ");
  AppendText(&message, next_step);
  AppendText(&message, L"\r\n");
  Fail(exit_code, message.text);
}

// The folder holding this executable, with no trailing separator.
static wchar_t *InstallFolder(void) {
  DWORD capacity = MAX_PATH;
  for (;;) {
    wchar_t *path = (wchar_t *)malloc(capacity * sizeof(wchar_t));
    if (path == NULL) FailOutOfMemory();
    DWORD length = GetModuleFileNameW(NULL, path, capacity);
    if (length == 0) {
      FailWithSystemError(kInternalFaultExitCode,
                          L"could not find the folder Alcove is installed in",
                          GetLastError(), L"Reinstall Alcove.");
    }
    if (length < capacity) {
      wchar_t *separator = wcsrchr(path, L'\\');
      if (separator == NULL) {
        FailWithSystemError(
            kInternalFaultExitCode,
            L"could not find the folder Alcove is installed in",
            ERROR_BAD_PATHNAME, L"Reinstall Alcove.");
      }
      *separator = L'\0';
      return path;
    }
    free(path);
    if (capacity >= kMaxPathLength) {
      FailWithSystemError(kInternalFaultExitCode,
                          L"could not find the folder Alcove is installed in",
                          ERROR_FILENAME_EXCED_RANGE,
                          L"Install Alcove in a folder with a shorter path.");
    }
    capacity *= 2;
  }
}

static wchar_t *JoinPath(const wchar_t *folder, const wchar_t *relative) {
  WideBuffer joined = {0};
  AppendText(&joined, folder);
  AppendText(&joined, relative);
  return joined.text;
}

// docker-entrypoint.sh's NODE_OPTIONS="<ceiling>${NODE_OPTIONS:+ $NODE_OPTIONS}":
// the ceiling first, so an operator's own --max-old-space-size after it wins.
static void PrependHeapCeiling(void) {
  WideBuffer options = {0};
  AppendText(&options, kHeapCeilingOption);
  DWORD needed = GetEnvironmentVariableW(L"NODE_OPTIONS", NULL, 0);
  if (needed > 1) {
    wchar_t *existing = (wchar_t *)malloc(needed * sizeof(wchar_t));
    if (existing == NULL) FailOutOfMemory();
    DWORD length = GetEnvironmentVariableW(L"NODE_OPTIONS", existing, needed);
    if (length > 0 && length < needed) {
      AppendText(&options, L" ");
      AppendText(&options, existing);
    }
    free(existing);
  }
  if (!SetEnvironmentVariableW(L"NODE_OPTIONS", options.text)) {
    FailWithSystemError(kUnavailableExitCode,
                        L"could not set NODE_OPTIONS for Node.js",
                        GetLastError(), L"Run the command again.");
  }
  free(options.text);
}

// Tells the console server that this launcher started it, so that it picks its
// own working folder and port and opens the browser
// (apps/console/src/server/nativeStart.ts).
static void MarkNativeConsole(void) {
  if (!SetEnvironmentVariableW(L"ALCOVE_NATIVE_LAUNCHER", L"1")) {
    FailWithSystemError(kUnavailableExitCode, L"could not start the console",
                        GetLastError(), L"Run the command again.");
  }
}

// Ctrl+C, Ctrl+Break and the close of the console window reach every process
// on the console, Node.js included. The launcher leaves them to Node.js and
// exits with the code it ends with. Windows ends the launcher as soon as its
// handler of a close returns, which would end Node.js with it (CreateChildJob),
// so that one never returns: wmain ends the process, or Windows does at its
// time limit for a close.
static BOOL WINAPI LeaveInterruptToChild(DWORD event) {
  InterlockedExchange(&interrupted, TRUE);
  if (event == CTRL_CLOSE_EVENT) Sleep(INFINITE);
  return event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT;
}

// A job that ends Node.js when the launcher's last handle to it closes, so a
// launcher ended from outside (Task Scheduler's End, for one) leaves no
// Node.js running. Node.js puts its own children in a job of its own.
static HANDLE CreateChildJob(void) {
  HANDLE job = CreateJobObjectW(NULL, NULL);
  if (job == NULL) return NULL;
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
  limits.BasicLimitInformation.LimitFlags =
      JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
      JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                               &limits, sizeof(limits))) {
    CloseHandle(job);
    return NULL;
  }
  return job;
}

// What to tell the operator when CreateProcessW fails with this error: a
// missing or damaged node.exe is fixed by reinstalling, a refusal by the
// computer's security settings is not.
static const wchar_t *StartFailureRemedy(DWORD error) {
  switch (error) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
    case ERROR_BAD_EXE_FORMAT:
      return L"Reinstall Alcove.";
    case ERROR_ACCESS_DENIED:
    case ERROR_ACCESS_DISABLED_BY_POLICY:
    case ERROR_VIRUS_INFECTED:
    case ERROR_VIRUS_DELETED:
    case ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION:
      return L"A security policy or security software on this computer may "
             L"be blocking Node.js. Ask the computer's administrator to "
             L"allow the node.exe at the path above.";
    default:
      return L"Run the command again. If it fails again, reinstall Alcove.";
  }
}

static void RequireDialog(HRESULT result) {
  if (SUCCEEDED(result)) return;
  FailWithSystemError(
      kUnavailableExitCode, L"could not show the folder dialog", (DWORD)result,
      L"Paste the folder's path on the console's page instead.");
}

// Shows Windows' folder dialog, opened at start_folder where that is a folder,
// and writes the path picked to standard output as UTF-8, or nothing where the
// dialog is cancelled. This process was started from a browser's request, so
// Windows does not give its windows the foreground. The dialog's owner is
// therefore an unseen window that stays above others, at the screen's center.
static int ChooseFolder(const wchar_t *start_folder) {
  RequireDialog(CoInitializeEx(
      NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE));
  IFileOpenDialog *dialog = NULL;
  RequireDialog(CoCreateInstance(&CLSID_FileOpenDialog, NULL,
                                 CLSCTX_INPROC_SERVER, &IID_IFileOpenDialog,
                                 (void **)&dialog));
  FILEOPENDIALOGOPTIONS options = 0;
  RequireDialog(dialog->lpVtbl->GetOptions(dialog, &options));
  RequireDialog(dialog->lpVtbl->SetOptions(
      dialog, options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM));
  dialog->lpVtbl->SetTitle(dialog, L"Choose the folder Alcove works in");
  IShellItem *start = NULL;
  if (SUCCEEDED(SHCreateItemFromParsingName(start_folder, NULL, &IID_IShellItem,
                                            (void **)&start))) {
    dialog->lpVtbl->SetFolder(dialog, start);
    start->lpVtbl->Release(start);
  }

  HWND owner = CreateWindowExW(
      WS_EX_TOPMOST | WS_EX_TOOLWINDOW, L"STATIC", NULL, WS_POPUP,
      GetSystemMetrics(SM_CXSCREEN) / 2, GetSystemMetrics(SM_CYSCREEN) / 2, 0,
      0, NULL, NULL, NULL, NULL);
  HRESULT shown = dialog->lpVtbl->Show(dialog, owner);
  if (shown == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return 0;
  RequireDialog(shown);

  IShellItem *picked = NULL;
  RequireDialog(dialog->lpVtbl->GetResult(dialog, &picked));
  wchar_t *path = NULL;
  RequireDialog(picked->lpVtbl->GetDisplayName(picked, SIGDN_FILESYSPATH,
                                               &path));
  if (!WriteUtf8(GetStdHandle(STD_OUTPUT_HANDLE), path, WC_ERR_INVALID_CHARS)) {
    FailWithSystemError(
        kUnavailableExitCode, L"could not pass on the folder picked",
        GetLastError(),
        L"Paste the folder's path on the console's page instead.");
  }
  return 0;
}

int wmain(int argc, wchar_t **argv) {
  if (argc == 3 && wcscmp(argv[1], kChooseFolderOption) == 0) {
    return ChooseFolder(argv[2]);
  }
  const int serves_console = argc > 1 && wcscmp(argv[1], L"serve") == 0;
  closes_its_window = serves_console && HasWindowOfItsOwn();

  wchar_t *install_folder = InstallFolder();
  wchar_t *node_path = JoinPath(install_folder, kNodeRelativePath);
  wchar_t *bundle_path = JoinPath(
      install_folder, serves_console ? kServerRelativePath : kCliRelativePath);

  // The program name is parsed by its own rule, quotes and no escapes, and a
  // Windows path holds no double quote.
  WideBuffer command_line = {0};
  AppendRepeated(&command_line, L'"', 1);
  AppendText(&command_line, node_path);
  AppendRepeated(&command_line, L'"', 1);
  if (!serves_console) AppendText(&command_line, L" --expose-gc");
  AppendRepeated(&command_line, L' ', 1);
  AppendQuotedArgument(&command_line, bundle_path);
  for (int i = serves_console ? 2 : 1; i < argc; ++i) {
    AppendRepeated(&command_line, L' ', 1);
    AppendQuotedArgument(&command_line, argv[i]);
  }
  if (command_line.length >= kMaxCommandLineLength) {
    Fail(
        kInvalidInputExitCode,
        L"alcove: the arguments are longer than Windows lets a command line "
        L"be. Pass fewer or shorter arguments.\r\n");
  }

  PrependHeapCeiling();
  if (serves_console) MarkNativeConsole();
  SetConsoleCtrlHandler(LeaveInterruptToChild, TRUE);

  // The caller's startup information, passed on whole, keeps its standard
  // handles and any C runtime descriptors it handed down for Node.js.
  STARTUPINFOW startup_info;
  GetStartupInfoW(&startup_info);
  PROCESS_INFORMATION process = {0};
  HANDLE job = CreateChildJob();
  if (!CreateProcessW(node_path, command_line.text, NULL, NULL, TRUE,
                      CREATE_SUSPENDED, NULL, NULL, &startup_info, &process)) {
    DWORD error = GetLastError();
    WideBuffer what = {0};
    AppendText(&what, L"could not start Node.js at ");
    AppendText(&what, node_path);
    FailWithSystemError(kInternalFaultExitCode, what.text, error,
                        StartFailureRemedy(error));
  }
  if (job != NULL && !AssignProcessToJobObject(job, process.hProcess)) {
    CloseHandle(job);
    job = NULL;
  }
  ResumeThread(process.hThread);
  CloseHandle(process.hThread);

  WaitForSingleObject(process.hProcess, INFINITE);
  DWORD exit_code = (DWORD)kInternalFaultExitCode;
  GetExitCodeProcess(process.hProcess, &exit_code);
  CloseHandle(process.hProcess);
  if (job != NULL) CloseHandle(job);
  // Ctrl+Break and the close of the window can end Node.js, with this code,
  // before they reach this process.
  if (exit_code != 0 && exit_code != (DWORD)STATUS_CONTROL_C_EXIT) {
    HoldWindow(exit_code);
  }
  return (int)exit_code;
}
