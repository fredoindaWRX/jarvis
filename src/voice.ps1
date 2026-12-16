# Offline voice input for Raiku (Windows built-in speech recognition).
# Prints one line per event: READY, WAKE, LISTENING, HEARD:<words> (the sound is in heard.wav), TEXT:<words>, NONE, ERROR:<message>
# Control files in $FlagDir:  wake.on = listen for the word "Raiku";  listen.flag = take one sentence now;
#                             reply.on = Raiku answers the wake word aloud, so pause before listening.
param([string]$FlagDir)

function Say([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }

try {
  Add-Type -AssemblyName System.Speech
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
  $engine.SetInputToDefaultAudioDevice()

  $phrases = New-Object System.Speech.Recognition.Choices
  $phrases.Add([string[]]@('rye koo', 'hey rye koo', 'ree koo', 'hey ree koo', 'hey jarvis'))
  $wake = New-Object System.Speech.Recognition.Grammar((New-Object System.Speech.Recognition.GrammarBuilder($phrases)))
  $dictation = New-Object System.Speech.Recognition.DictationGrammar
  $engine.LoadGrammar($wake)
  $engine.LoadGrammar($dictation)
  $engine.EndSilenceTimeout = [TimeSpan]::FromSeconds(1.2)
  $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromSeconds(1.5)
} catch {
  Say ("ERROR:" + $_.Exception.Message)
  exit 1
}

Say 'READY'
$flag = Join-Path $FlagDir 'listen.flag'
$wakeOn = Join-Path $FlagDir 'wake.on'

while ($true) {
  try {
    $listen = Test-Path $flag
    if (-not $listen) {
      if (Test-Path $wakeOn) {
        $wake.Enabled = $true; $dictation.Enabled = $false
        $r = $engine.Recognize([TimeSpan]::FromSeconds(2))
        if ($r -and $r.Confidence -ge 0.85) {
          $listen = $true; Say 'WAKE'
          # Raiku says "Yes?" out loud; wait so the microphone does not take his voice for the user's.
          if (Test-Path (Join-Path $FlagDir 'reply.on')) { Start-Sleep -Milliseconds 1100 }
        }
      } else {
        Start-Sleep -Milliseconds 300
      }
    }
    if ($listen) {
      Remove-Item $flag -ErrorAction SilentlyContinue
      $wake.Enabled = $false; $dictation.Enabled = $true
      Say 'LISTENING'
      $r = $engine.Recognize([TimeSpan]::FromSeconds(7))
      if ($r -and $r.Text) {
        # Save what was said, so Raiku can transcribe the sound itself with a better engine than this one.
        $saved = $false
        try {
          $out = [IO.File]::Create((Join-Path $FlagDir 'heard.wav'))
          try { $r.Audio.WriteToWaveStream($out); $saved = $true } finally { $out.Close() }
        } catch {}
        if ($saved) { Say ('HEARD:' + $r.Text) } else { Say ('TEXT:' + $r.Text) }
      } else { Say 'NONE' }
    }
  } catch {
    Say ("ERROR:" + $_.Exception.Message)
    Start-Sleep -Seconds 5
  }
}
