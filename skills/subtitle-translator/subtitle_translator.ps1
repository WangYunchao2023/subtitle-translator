param(
    [Parameter(Mandatory=$true)]
    [string]$InputFile,
    [string]$OutputFile,
    [switch]$ParseOnly,
    [double]$SilenceThreshold = 1.5,
    [string]$ApiKey,
    [string]$ApiBase = "https://api.minimax.chat/v1"
)

$ErrorActionPreference = "Stop"

function Parse-TimeToSeconds {
    param([string]$Time)
    if ($Time -match '^(\d{2}):(\d{2}):(\d{2})\.(\d{3})$') {
        $h = [int]$matches[1]
        $m = [int]$matches[2]
        $s = [int]$matches[3]
        $ms = [int]$matches[4]
        return $h * 3600 + $m * 60 + $s + $ms / 1000.0
    }
    return 0
}

function Main {
    $InputDir = [System.IO.Path]::GetDirectoryName($InputFile)
    
    $lines = Get-Content -Path $InputFile -Encoding UTF8
    
    $paragraphs = @()
    $currentPara = $null
    $silenceCount = 0
    
    foreach ($line in $lines) {
        $line = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        
        if ($line -match '^\[(\d{2}:\d{2}:\d{2}\.\d{3})\]\s*-->\s*\[(\d{2}:\d{2}:\d{2}\.\d{3})\]\s*(.*)$') {
            $t1 = $matches[1]
            $t2 = $matches[2]
            $text = $matches[3].Trim()
            
            # Check for silence marker (starts with '静' = Unicode 38745)
            $isSilence = $false
            if ($text.Length -ge 2 -and $text[0] -eq '[' -and [int]$text[1] -eq 38745) {
                $isSilence = $true
                $silenceCount++
            }
            
            $t1Sec = Parse-TimeToSeconds $t1
            $t2Sec = Parse-TimeToSeconds $t2
            $durSec = $t2Sec - $t1Sec
            
            if ($isSilence) {
                if ($currentPara -ne $null) {
                    $paragraphs += $currentPara
                }
                $currentPara = @{
                    StartTime = $t1
                    EndTime = $t2
                    Duration = $durSec
                    Segments = @(@{
                        StartTime = $t1
                        EndTime = $t2
                        Content = ""
                        Duration = $durSec
                        IsSilence = $true
                    })
                    IsSilence = $true
                    OriginalText = ""
                    Translations = @()
                }
                $paragraphs += $currentPara
                $currentPara = $null
            }
            else {
                if ($currentPara -ne $null) {
                    $lastEndSec = Parse-TimeToSeconds $currentPara.EndTime
                    $gap = $t1Sec - $lastEndSec
                    if ($gap -gt $SilenceThreshold) {
                        $paragraphs += $currentPara
                        $currentPara = $null
                    }
                }
                
                if ($currentPara -eq $null) {
                    $currentPara = @{
                        StartTime = $t1
                        EndTime = $t2
                        Duration = 0.0
                        Segments = @()
                        IsSilence = $false
                        OriginalText = ""
                        Translations = @()
                    }
                }
                
                $currentPara.EndTime = $t2
                $currentPara.Duration += $durSec
                $currentPara.Segments += @{
                    StartTime = $t1
                    EndTime = $t2
                    Content = $text
                    Duration = $durSec
                    IsSilence = $false
                }
                $currentPara.OriginalText += $text + " "
            }
        }
    }
    
    if ($currentPara -ne $null) {
        $paragraphs += $currentPara
    }
    
    foreach ($p in $paragraphs) {
        $p.OriginalText = $p.OriginalText.Trim()
    }
    
    $translatableCount = ($paragraphs | Where-Object { -not $_.IsSilence }).Count
    Write-Host "Parsed: $($paragraphs.Count) paragraphs ($translatableCount translatable, $silenceCount silence)"
    
    $jsonPath = Join-Path $InputDir "segments.json"
    $jsonData = @{
        silenceThreshold = $SilenceThreshold
        totalParagraphs = $paragraphs.Count
        paragraphs = @($paragraphs | ForEach-Object {
            @{
                startTime = $_.StartTime
                endTime = $_.EndTime
                duration = [math]::Round($_.Duration, 2)
                segmentCount = $_.Segments.Count
                isSilence = $_.IsSilence
                originalText = $_.OriginalText
                translations = $_.Translations
            }
        })
    }
    $jsonData | ConvertTo-Json -Depth 10 | Out-File -FilePath $jsonPath -Encoding UTF8
    Write-Host "JSON saved: $jsonPath"
    
    if ($ParseOnly) {
        Write-Host "ParseOnly mode - stopping here"
        return
    }
    
    if ([string]::IsNullOrWhiteSpace($ApiKey)) {
        Write-Host "No ApiKey provided"
        return
    }
    
    if ([string]::IsNullOrWhiteSpace($OutputFile)) {
        $OutputFile = Join-Path $InputDir "$([System.IO.Path]::GetFileNameWithoutExtension($InputFile))_en.txt"
    }
    
    Write-Host "Translating..."
    $translated = 0
    
    foreach ($i in 0..($paragraphs.Count-1)) {
        $p = $paragraphs[$i]
        if ($p.IsSilence) { continue }
        
        Write-Host "Paragraph $($i+1)/$($paragraphs.Count)..." -NoNewline
        
        $prompt = @"
=== Segment $($i+1) ===
Duration: $($p.Duration.ToString('F2')) seconds, $($p.Segments.Count) timestamps

Timestamps:
"@
        foreach ($s in $p.Segments) {
            $prompt += "  $($s.StartTime) --> $($s.EndTime)`n"
        }
        $prompt += @"

Original: $($p.OriginalText)

Translate to English. Keep concise. Allocate proportionally across timestamps.
Output format:
[1] "translation 1"
[2] "translation 2"
"@
        
        try {
            $systemPrompt = "You are an English Translation Robot. OUTPUT 100% ENGLISH ONLY. Chinese names like Wang Jingwei. Translate idioms to English meaning. Output exactly as many lines as timestamps. Format: [number] `"translation`"."
            
            $body = @{
                model = "MiniMax-M2.7"
                messages = @(
                    @{role="system"; content=$systemPrompt}
                    @{role="user"; content=$prompt}
                )
                temperature = 0.01
            }
            
            $bodyJson = $body | ConvertTo-Json -Depth 5
            
            $headers = @{
                "Content-Type" = "application/json; charset=utf-8"
                "Authorization" = "Bearer $ApiKey"
            }
            
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($bodyJson)
            $resp = Invoke-RestMethod -Uri "$ApiBase/chat/completions" -Method Post -Headers $headers -Body $bytes -TimeoutSec 120
            
            $content = $resp.choices[0].message.content
            
            # Remove thinking tags
            if ($content -match '\<\/think\>') {
                $content = $content -replace '.*?\<\/think\>', ''
            }
            
            $respLines = $content -split "`n" | ForEach-Object { $_.Trim() }
            
            $transTexts = @()
            for ($j = 0; $j -lt $p.Segments.Count; $j++) {
                $transTexts += ""
            }
            
            foreach ($t in $respLines) {
                if ($t -match '^\[(\d+)\]\s*""([^""]*)""') {
                    $idx = [int]$matches[1] - 1
                    $text = $matches[2].Trim()
                    if ($idx -ge 0 -and $idx -lt $p.Segments.Count) {
                        $transTexts[$idx] = $text
                    }
                }
            }
            
            $paragraphs[$i].Translations = $transTexts
            $translated++
            Write-Host " OK"
        }
        catch {
            Write-Host " FAILED: $($_.Exception.Message)"
        }
    }
    
    Write-Host "Translated: $translated paragraphs"
    
    $outputLines = @()
    foreach ($p in $paragraphs) {
        if ($p.IsSilence) {
            $outputLines += "$($p.Segments[0].StartTime) --> $($p.Segments[0].EndTime)"
        }
        elseif ($p.Translations.Count -gt 0) {
            for ($j = 0; $j -lt $p.Segments.Count; $j++) {
                $s = $p.Segments[$j]
                $t = if ($j -lt $p.Translations.Count) { $p.Translations[$j] } else { "" }
                $outputLines += "$($s.StartTime) --> $($s.EndTime) $t"
            }
        }
    }
    
    $outputLines -join "`n" | Out-File -FilePath $OutputFile -Encoding UTF8
    Write-Host "Output saved: $OutputFile"
}

Main
