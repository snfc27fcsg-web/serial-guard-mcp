{{- define "serial-guard.fullname" -}}
{{- printf "%s-serial-guard" .Release.Name | trunc 63 -}}
{{- end -}}

{{/*
Resolve the master token: explicit value first, then reuse an existing
Secret on upgrade (stable), otherwise generate a random one on first install.
*/}}
{{- define "serial-guard.masterToken" -}}
{{- $token := .Values.secret.masterToken -}}
{{- if not $token -}}
  {{- $existing := lookup "v1" "Secret" .Release.Namespace (include "serial-guard.fullname" .) -}}
  {{- if and $existing (index $existing.data "master-token") -}}
    {{- $token = (index $existing.data "master-token") | b64dec -}}
  {{- else -}}
    {{- $token = randAlphaNum 32 -}}
  {{- end -}}
{{- end -}}
{{- $token -}}
{{- end -}}
