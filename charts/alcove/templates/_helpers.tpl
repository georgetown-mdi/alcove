{{/* The name the objects take, which is not the chart's own name (Chart.yaml). */}}
{{- define "alcove.name" -}}
alcove
{{- end -}}

{{/* The prefix of every object's name, short enough for "<prefix>-exchange" to fit a CronJob's 52 characters. */}}
{{- define "alcove.fullname" -}}
{{- $name := include "alcove.name" . -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 40 | trimSuffix "-" -}}
{{- else if contains $name .Release.Name -}}
{{- .Release.Name | trunc 40 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 40 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "alcove.selectorLabels" -}}
app.kubernetes.io/name: {{ include "alcove.name" . }}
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
{{- else if and .Values.config.existingConfigMap .Values.keyStore.backend -}}
{{- fail "keyStore.backend writes the key_store block into config.alcoveYaml, so it cannot be used with config.existingConfigMap: set config.alcoveYaml instead" -}}
{{- else if .Values.config.existingConfigMap -}}
{{- .Values.config.existingConfigMap -}}
{{- else if .Values.config.alcoveYaml -}}
{{- include "alcove.fullname" . }}-config
{{- else -}}
{{- fail "set config.alcoveYaml to the content of your alcove.yaml, or config.existingConfigMap to a ConfigMap holding it" -}}
{{- end -}}
{{- end -}}

{{/* Whether the shared secret is kept in a key store rather than the key file. */}}
{{- define "alcove.usesKeyStore" -}}
{{- if .Values.keyStore.backend -}}true{{- end -}}
{{- end -}}

{{/*
alcove.yaml's key_store block, from the keyStore values. Optional fields left
empty are left out, so the CLI applies its own defaults.
*/}}
{{- define "alcove.keyStoreBlock" -}}
{{- $store := .Values.keyStore -}}
{{- $auth := dict "method" $store.auth.method "role" (required "set keyStore.auth.role to the Vault role bound to the pod's service account" $store.auth.role) -}}
{{- with $store.auth.mount }}{{ $_ := set $auth "mount" . }}{{ end -}}
{{- with $store.auth.serviceAccountToken }}{{ $_ := set $auth "service_account_token" . }}{{ end -}}
{{- $block := dict "backend" $store.backend "address" (required "set keyStore.address to the Vault server, such as https://vault.example.org:8200" $store.address) "path" (required "set keyStore.path to the secret's path, such as alcove/agency-b" $store.path) "auth" $auth -}}
{{- with $store.mount }}{{ $_ := set $block "mount" . }}{{ end -}}
{{- dict "key_store" $block | toYaml -}}
{{- end -}}

{{/* The alcove.yaml the chart's ConfigMap holds: the configuration as given, and the key_store block when keyStore is set. */}}
{{- define "alcove.configYaml" -}}
{{- if include "alcove.usesKeyStore" . -}}
{{- if regexMatch "(?m)^(key_store|keyStore)[ \t]*:" .Values.config.alcoveYaml -}}
{{- fail "config.alcoveYaml holds a key_store block and keyStore.backend is set: remove the block, and the chart writes it from the keyStore values" -}}
{{- end -}}
{{- printf "%s\n%s\n" (.Values.config.alcoveYaml | trimSuffix "\n") (include "alcove.keyStoreBlock" .) -}}
{{- else -}}
{{- .Values.config.alcoveYaml -}}
{{- end -}}
{{- end -}}

{{- define "alcove.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- .Values.serviceAccount.name | default (include "alcove.fullname" .) -}}
{{- else -}}
{{- .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{- define "alcove.keyClaim" -}}
{{- .Values.keyVolume.existingClaim | default (printf "%s-key" (include "alcove.fullname" .)) -}}
{{- end -}}

{{- define "alcove.dataClaim" -}}
{{- .Values.dataVolume.existingClaim | default (printf "%s-data" (include "alcove.fullname" .)) -}}
{{- end -}}

{{- define "alcove.containerSecurityContext" -}}
readOnlyRootFilesystem: true
allowPrivilegeEscalation: false
capabilities:
  drop: [ALL]
{{- end -}}

{{/*
The Job spec the provisioning Job and the CronJob share. Called with a dict of
the root context ("root") and whether this is the provisioning Job
("provision"), which alone mounts the invitation and passes --invitation.

backoffLimit is 0 and no value moves it: only exit 69 may be retried, and a
retry after exit 73 conducts a second exchange (docs/CLI.md, Logs, and what the
exit code tells the scheduler). The next scheduled run is the retry.

The signing identity is copied out of its Secret into a memory volume by an
init container: under fsGroup the kubelet adds group read to a Secret's files,
and the CLI warns about a signing key any group can read.
*/}}
{{- define "alcove.jobSpec" -}}
{{- $root := .root -}}
{{- $values := $root.Values -}}
{{- $keyStore := include "alcove.usesKeyStore" $root -}}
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
    {{- with include "alcove.serviceAccountName" $root }}
    serviceAccountName: {{ . }}
    {{- end }}
    {{- with $values.imagePullSecrets }}
    imagePullSecrets:
      {{- toYaml . | nindent 6 }}
    {{- end }}
    securityContext:
      {{- toYaml $values.podSecurityContext | nindent 6 }}
    {{- if $values.signing.identitySecret }}
    initContainers:
      - name: signing-identity
        image: {{ include "alcove.image" $root | quote }}
        command:
          - sh
          - -c
          - umask 077 && cp -L /run/signing-secret/* /run/signing/ && chmod 600 /run/signing/*
        securityContext:
          {{- include "alcove.containerSecurityContext" $root | nindent 10 }}
        {{- with $values.resources }}
        resources:
          {{- toYaml . | nindent 10 }}
        {{- end }}
        volumeMounts:
          - name: signing-secret
            mountPath: /run/signing-secret
            readOnly: true
          - name: signing
            mountPath: /run/signing
    {{- end }}
    containers:
      - name: alcove
        image: {{ include "alcove.image" $root | quote }}
        args:
          - exchange
          - {{ $values.exchange.inputFile | quote }}
          - {{ $values.exchange.resultsFolder | quote }}
          - --config-file
          - /config/alcove.yaml
          {{- if not $keyStore }}
          - --key-file
          - /run/key/.alcove.key
          {{- end }}
          {{- if .provision }}
          - --invitation
          - "@/run/invitation/invitation"
          {{- end }}
        securityContext:
          {{- include "alcove.containerSecurityContext" $root | nindent 10 }}
        {{- with $values.resources }}
        resources:
          {{- toYaml . | nindent 10 }}
        {{- end }}
        {{- $ownCaCerts := false }}
        {{- range $values.extraEnv }}
        {{- if eq .name "NODE_EXTRA_CA_CERTS" }}{{ $ownCaCerts = true }}{{ end }}
        {{- end }}
        {{- if or $values.caCertificate.configMap $values.extraEnv }}
        env:
          {{- if and $values.caCertificate.configMap (not $ownCaCerts) }}
          - name: NODE_EXTRA_CA_CERTS
            value: /run/ca-certificate/ca.crt
          {{- end }}
          {{- with $values.extraEnv }}
          {{- toYaml . | nindent 10 }}
          {{- end }}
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
          {{- if not $keyStore }}
          - name: key
            mountPath: /run/key
          {{- end }}
          - name: data
            mountPath: /data
          - name: tmp
            mountPath: /tmp
          {{- if $values.signing.identitySecret }}
          - name: signing
            mountPath: /run/signing
            readOnly: true
          {{- end }}
          {{- if $values.caCertificate.configMap }}
          - name: ca-certificate
            mountPath: /run/ca-certificate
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
      {{- if not $keyStore }}
      - name: key
        persistentVolumeClaim:
          claimName: {{ include "alcove.keyClaim" $root }}
      {{- end }}
      - name: data
        persistentVolumeClaim:
          claimName: {{ include "alcove.dataClaim" $root }}
      - name: tmp
        emptyDir:
          medium: Memory
          sizeLimit: 16Mi
      {{- if $values.signing.identitySecret }}
      - name: signing-secret
        secret:
          secretName: {{ $values.signing.identitySecret }}
          defaultMode: 0440
      - name: signing
        emptyDir:
          medium: Memory
          sizeLimit: 1Mi
      {{- end }}
      {{- with $values.caCertificate }}
      {{- if .configMap }}
      - name: ca-certificate
        configMap:
          name: {{ .configMap | quote }}
          items:
            - key: {{ .key | quote }}
              path: ca.crt
      {{- end }}
      {{- end }}
      {{- with $values.extraVolumes }}
      {{- toYaml . | nindent 6 }}
      {{- end }}
{{- end -}}
