// Shared by request context and the task kernel; existing tasks keep their snapshot.
export function requestPermissions(config, input = {}) {
  return { mode: config.permissionMode, desktop: config.permissionMode === 'test-full' || input.desktop === true,
    shell: config.permissionMode === 'test-full' || input.shell === true,
    ...(config.fileAccess==='computer'?{fileAccess:'computer'}:{}) };
}
