{{- define "tp.image" -}}
{{ .root.Values.imageRegistry }}/{{ .root.Values.imagePrefix }}-{{ .name }}:{{ .tag }}
{{- end -}}
{{- define "tp.labels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/part-of: task-platform
{{- end -}}
{{- define "tp.podSecurity" -}}
securityContext:
  runAsNonRoot: true
  seccompProfile: { type: RuntimeDefault }
{{- end -}}
{{- define "tp.containerSecurity" -}}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities: { drop: [ALL] }
{{- end -}}
{{- define "tp.appEnv" -}}
- name: APP_VERSION
  value: {{ .tag | quote }}
- name: DATABASE_URL
  valueFrom: { secretKeyRef: { name: {{ .root.Values.secretName }}, key: DATABASE_URL } }
- name: AMQP_URL
  valueFrom: { secretKeyRef: { name: {{ .root.Values.secretName }}, key: AMQP_URL } }
{{- end -}}
