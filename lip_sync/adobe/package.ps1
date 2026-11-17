param([Parameter(Mandatory)][string] $Out)

$ErrorActionPreference = 'Stop'
$destination = [System.IO.Path]::GetFullPath($Out)
$temporary = $destination + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
$prefix = 'com.aliyat.lipsync/'
$archive = [IO.Compression.ZipFile]::Open($temporary, [IO.Compression.ZipArchiveMode]::Create)
try {
    try {
        foreach ($file in @('CSXS/manifest.xml', 'README.md', 'author.js', 'bridge.jsx', 'bundle.js',
                            'index.html', 'panel.css', 'panel.js')) {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, (Join-Path $PSScriptRoot $file), ($prefix + $file))
        }
        foreach ($file in @('analysis.py', 'core.py', 'export.py', 'lip_sync.py')) {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, (Join-Path (Split-Path -Parent $PSScriptRoot) $file), ($prefix + 'engine/' + $file))
        }
    } finally {
        $archive.Dispose()
    }
    [IO.File]::Move($temporary, $destination, $true)
} finally {
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
}
