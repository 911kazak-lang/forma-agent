$ErrorActionPreference = 'Stop'
$key = [Security.Cryptography.RSA]::Create(2048)
$request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
  'CN=localhost', $key, [Security.Cryptography.HashAlgorithmName]::SHA256,
  [Security.Cryptography.RSASignaturePadding]::Pkcs1
)
$names = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$names.AddDnsName('localhost')
$names.AddIpAddress([Net.IPAddress]::Loopback)
$request.CertificateExtensions.Add($names.Build())
$now = [DateTimeOffset]::UtcNow
$certificate = $request.CreateSelfSigned($now.AddMinutes(-2), $now.AddHours(2))
try {
  $bytes = $certificate.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx, 'forma-local-test')
  @{pfx=[Convert]::ToBase64String($bytes);cert=[Convert]::ToBase64String($certificate.RawData)} | ConvertTo-Json -Compress
} finally {
  $certificate.Dispose()
  $key.Dispose()
}
