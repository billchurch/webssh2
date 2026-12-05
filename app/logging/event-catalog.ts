// app/logging/event-catalog.ts
// Central catalogue of structured logging event identifiers

export const LOG_EVENT_NAMES = [
  'auth_attempt',
  'auth_success',
  'auth_failure',
  'ssh_algorithms_negotiated',
  'connection_failure',
  'session_init',
  'session_start',
  'session_end',
  'ssh_command',
  'pty_resize',
  'idle_timeout',
  'policy_block',
  'csp_violation',
  'error',
  'credential_replay',
  'credential_replay_refused',
  // Socket boundary events
  'socket_payload_invalid',
  'socket_handler_error',
  'socket_limit',
  'memory_pressure',
  'socket_origin_rejected',
  // Process-level failures
  'process_error',
  // SFTP events
  'sftp_list',
  'sftp_stat',
  'sftp_mkdir',
  'sftp_delete',
  'sftp_upload_start',
  'sftp_upload_chunk',
  'sftp_upload_complete',
  'sftp_upload_cancel',
  'sftp_download_start',
  'sftp_download_chunk',
  'sftp_download_complete',
  'sftp_download_cancel',
  // Prompt events
  'prompt_sent',
  'prompt_response',
  'prompt_timeout',
  'prompt_error',
  // Configuration / theming
  'theming_config_invalid',
  'transport_config_invalid',
  'terminal_config_invalid',
  'connection_info_config_invalid',
  'basic_auth_hosts_config_invalid',
  'allowed_subnets_config_invalid',
  'env_boolean_invalid',
  'algorithm_preset_config_invalid',
  'algorithm_audit_config_invalid',
  'security_posture',
  // Configuration / environment
  'env_var_deprecated',
  'session_secret_generated'
] as const

export type LogEventName = typeof LOG_EVENT_NAMES[number]

const EVENT_NAME_SET = new Set<string>(LOG_EVENT_NAMES)

export function isLogEventName(candidate: string): candidate is LogEventName {
  return EVENT_NAME_SET.has(candidate)
}
