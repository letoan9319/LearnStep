<#
.SYNOPSIS
    Bien dich bao cao LaTeX LearnStep (docs/report/main.tex) ra main.pdf bang XeLaTeX.
.DESCRIPTION
    Tu dong tim xelatex trong PATH hoac %APPDATA%\TinyTeX\bin\windows,
    chay 3 luot bien dich de on dinh Muc luc, Danh sach hinh/bang, tham chieu
    va khung trang bia, dong thoi don cac tep tam neu khong truyen -KeepAux.
#>
[CmdletBinding()]
param(
    [switch]$KeepAux
)

$ErrorActionPreference = "Stop"
$ReportDir = Split-Path -Parent $MyInvocation.MyCommand.Path

function Find-XeLaTeX {
    $cmd = Get-Command xelatex -ErrorAction SilentlyContinue
    if ($cmd) {
        return $cmd.Source
    }
    $tinyTexBin = Join-Path $env:APPDATA "TinyTeX\bin\windows"
    $candidate = Join-Path $tinyTexBin "xelatex.exe"
    if (Test-Path $candidate) {
        $env:Path = "$tinyTexBin;$env:Path"
        return $candidate
    }
    throw "Khong tim thay xelatex. Hay cai TinyTeX hoac them thu muc bin cua TeX Live/MiKTeX vao PATH."
}

function Find-ToolInSameDirOrPath {
    param(
        [string]$PrimaryExePath,
        [string]$ToolName
    )
    $exeDir = Split-Path -Parent $PrimaryExePath
    foreach ($name in @("$ToolName.exe", $ToolName)) {
        $sibling = Join-Path $exeDir $name
        if (Test-Path $sibling) {
            return $sibling
        }
    }
    $cmd = Get-Command $ToolName -ErrorAction SilentlyContinue
    if ($cmd) {
        return $cmd.Source
    }
    throw "Khong tim thay $ToolName cung thu muc voi $PrimaryExePath hoac trong PATH."
}

$xelatex = Find-XeLaTeX
$xdvipdfmx = Find-ToolInSameDirOrPath -PrimaryExePath $xelatex -ToolName "xdvipdfmx"
Write-Output "Dang su dung: $xelatex"

Push-Location $ReportDir
try {
    for ($pass = 1; $pass -le 3; $pass++) {
        Write-Output "=== Luot bien dich $pass/3 ==="
        & $xelatex -no-pdf -interaction=nonstopmode -halt-on-error main.tex | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Write-Error "Bien dich that bai o luot $pass. Kiem tra tep main.log trong $ReportDir."
            exit $LASTEXITCODE
        }
    }

    Write-Output "=== Xuat PDF tu main.xdv ==="
    & $xdvipdfmx -q -o main.pdf main.xdv
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Xuat main.pdf bang xdvipdfmx that bai. Kiem tra tep main.log trong $ReportDir."
        exit $LASTEXITCODE
    }

    $pdf = Get-Item (Join-Path $ReportDir "main.pdf")
    $sizeMb = [Math]::Round($pdf.Length / 1MB, 2)
    Write-Output "Bien dich thanh cong: $($pdf.FullName) ($sizeMb MB)"

    if (-not $KeepAux) {
        $auxExts = @("*.aux", "*.log", "*.out", "*.toc", "*.lof", "*.lot", "*.xdv")
        foreach ($pattern in $auxExts) {
            Remove-Item (Join-Path $ReportDir $pattern) -Force -ErrorAction SilentlyContinue
        }
        Write-Output "Da don cac tep phu tro tam."
    }
}
finally {
    Pop-Location
}
