{{/* The prefix of every object's name, short enough for "<prefix>-exchange" to fit a CronJob's 52 characters. */}}
{{- define "alcove.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 40 | trimSuffix "-" -}}
{{- else if contains .Chart.Name .Release.Name -}}
{{- .Release.Name | trunc 40 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 40 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "alcove.selectorLabels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "alcove.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "alcove.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "alcove.image" -}}
{{- $tag := .Values.image.tag | default .Chart.AppVersion -}}
{{- if .Values.image.digest -}}
{{- printf "%s:%s@%s" .Values.image.repository $tag .Values.image.digest -}}
{{- else -}}
{{- printf "%s:%s" .Values.image.repository $tag -}}
{{- end -}}
{{- end -}}

{{- define "alcove.configMapName" -}}
{{- if and .Values.config.alcoveYaml .Values.config.existingConfigMap -}}
{{- fail "set config.alcoveYaml or config.existingConfigMap, not both" -}}
{{- else if .Values.config.existingConfigMap -}}
{{- .Values.config.existingConfigMap -}}
{{- else if .Values.config.alcoveYaml -}}
{{- include "alcove.fullname" . }}-config
{{- else -}}
{{- fail "set config.alcoveYaml to the content of your alcove.yaml, or config.existingConfigMap to a ConfigMap holding it" -}}
{{- end -}}
{{- end -}}

{{- define "alcove.keyClaim" -}}
{{- .Values.keyVolume.existingClaim | default (printf "%s-key" (include "alcove.fullname" .)) -}}
{{- end -}}

{{- define "alcove.dataClaim" -}}
{{- .Values.dataVolume.existingClaim | default (printf "%s-data" (include "alcove.fullname" .)) -}}
{{- end -}}

{{/*
The Job spec the provisioning Job and the CronJob share. Called with a dict of
the root context ("root") and whether this is the provisioning Job
("provision"), which alone mounts the invitation and passes --invitation.

backoffLimit is 0 and no value moves it: only exit 69 may be retried, and a
retry after exit 73 conducts a second exchange (docs/CLI.md, Logs, and what the
exit code tells the scheduler). The next scheduled run is the retry.
*/}}
{{- define "alcove.jobSpec" -}}
{{- $root := .root -}}
{{- $values := $root.Values -}}
backoffLimit: 0
activeDeadlineSeconds: {{ $values.activeDeadlineSeconds }}
podFailurePolicy:
  rules:
    - action: FailJob
      onExitCodes:
        containerName: alcove
        operator: In
        values: [65, 77]
template:
  metadata:
    labels:
      {{- include "alcove.selectorLabels" $root | nindent 6 }}
  spec:
    restartPolicy: Never
    {{- with $values.imagePullSecrets }}
    imagePullSecrets:
      {{- toYaml . | nindent 6 }}
    {{- end }}
    securityContext:
      {{- toYaml $values.podSecurityContext | nindent 6 }}
    containers:
      - name: alcove
        image: {{ include "alcove.image" $root | quote }}
        args:
          - exchange
          - {{ $values.exchange.inputFile | quote }}
          - {{ $values.exchange.resultsFolder | quote }}
          - --config-file
          - /config/alcove.yaml
          - --key-file
          - /run/key/.alcove.key
          {{- if .provision }}
          - --invitation
          - "@/run/invitation/invitation"
          {{- end }}
        securityContext:
          readOnlyRootFilesystem: true
          allowPrivilegeEscalation: false
          capabilities:
            drop: [ALL]
        {{- with $values.resources }}
        resources:
          {{- toYaml . | nindent 10 }}
        {{- end }}
        volumeMounts:
          - name: config
            mountPath: /config
            readOnly: true
          {{- if .provision }}
          - name: invitation
            mountPath: /run/invitation
            readOnly: true
          {{- end }}
          - name: key
            mountPath: /run/key
          - name: data
            mountPath: /data
          - name: tmp
            mountPath: /tmp
          {{- if $values.signing.identitySecret }}
          - name: signing
            mountPath: /run/signing
            readOnly: true
          {{- end }}
          {{- with $values.extraVolumeMounts }}
          {{- toYaml . | nindent 10 }}
          {{- end }}
    volumes:
      - name: config
        configMap:
          name: {{ include "alcove.configMapName" $root }}
      {{- if .provision }}
      - name: invitation
        secret:
          secretName: {{ $values.provisioning.invitationSecret }}
          defaultMode: 0440
      {{- end }}
      - name: key
        persistentVolumeClaim:
          claimName: {{ include "alcove.keyClaim" $root }}
      - name: data
        persistentVolumeClaim:
          claimName: {{ include "alcove.dataClaim" $root }}
      - name: tmp
        emptyDir:
          medium: Memory
          sizeLimit: 16Mi
      {{- if $values.signing.identitySecret }}
      - name: signing
        secret:
          secretName: {{ $values.signing.identitySecret }}
          defaultMode: 0600
      {{- end }}
      {{- with $values.extraVolumes }}
      {{- toYaml . | nindent 6 }}
      {{- end }}
{{- end -}}
