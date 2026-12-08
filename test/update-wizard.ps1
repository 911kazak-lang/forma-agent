param([Parameter(Mandatory)][string]$Installer)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$expectedFile = [IO.Path]::GetFullPath($Installer)
$processName = [IO.Path]::GetFileNameWithoutExtension($expectedFile)
$deadline = (Get-Date).AddMinutes(2)
$clickedLanguage = $false
$started = $false
$buttonType = [Windows.Automation.PropertyCondition]::new(
  [Windows.Automation.AutomationElement]::ControlTypeProperty,
  [Windows.Automation.ControlType]::Button
)
while ((Get-Date) -lt $deadline) {
  $candidates = @(Get-Process -Name $processName -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $expectedFile })
  if ($started -and $candidates.Count -eq 0) { return }
  foreach ($candidate in $candidates) {
    $started = $true
    if (-not $candidate.MainWindowHandle) { continue }
    try {
      $window = [Windows.Automation.AutomationElement]::FromHandle($candidate.MainWindowHandle)
      foreach ($button in $window.FindAll([Windows.Automation.TreeScope]::Descendants, $buttonType)) {
        if (-not $button.Current.IsEnabled -or $button.Current.IsOffscreen) { continue }
        $label = ($button.Current.Name -replace '&', '').Trim()
        if ($label -match '^(OK|ОК)$' -and $window.Current.Name -eq 'Installer Language' -and -not $clickedLanguage) {
          $clickedLanguage = $true
        } elseif ($label -notmatch '^(Next\s*>?|Далее\s*>?|Install|Установить|Finish|Готово)$') {
          continue
        }
        $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        break
      }
    } catch [Windows.Automation.ElementNotAvailableException] { }
  }
  Start-Sleep -Milliseconds 450
}
throw 'The update installer did not finish its wizard in time.'
