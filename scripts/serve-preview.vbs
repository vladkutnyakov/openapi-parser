' Один клик по ярлыку: поднимает сервер спеки скрыто (если не запущен) и открывает окно-приложение Chrome.
' Остановка — taskkill по PID из `netstat -ano | findstr LISTENING | findstr :4173`.
Option Explicit
Dim sh, fs, repo, i
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
repo = fs.GetParentFolderName(fs.GetParentFolderName(WScript.ScriptFullName))

' LISTENING обязателен: после остановки сервера в netstat остаётся TIME_WAIT с :4173,
' и без этой проверки ярлык открывал бы окно на мёртвый сервер.
Function PortListening()
  Dim o, ln
  ' Без -p tcp: на Windows он фильтрует только IPv4, а vite preview слушает [::1]:4173.
  Set o = sh.Exec("cmd /c netstat -aon")
  For Each ln In Split(o.StdOut.ReadAll, vbCrLf)
    If InStr(ln, ":4173 ") > 0 And InStr(ln, "LISTENING") > 0 Then
      PortListening = True
      Exit Function
    End If
  Next
  PortListening = False
End Function

If Not PortListening() Then
  ' dist собирается npm run build; без него vite preview умирает молча в скрытом окне.
  If Not fs.FileExists(repo & "\apps\web\dist\index.html") Then
    MsgBox "dist отсутствует — сначала выполните npm run build в корне репозитория.", 48, "OpenAPI Types Tools"
    WScript.Quit
  End If
  sh.CurrentDirectory = repo
  sh.Run "cmd /c npm run preview -w apps/web -- --port 4173 --strictPort", 0, False
  For i = 1 To 40
    If PortListening() Then Exit For
    WScript.Sleep 250
  Next
  ' Скрипт стартовал молча — без этой подсказки провал выглядел бы как «ничего не произошло».
  If Not PortListening() Then
    MsgBox "Сервер не поднялся за 10 с. Проверьте, что npm run build проходит, и запустите npm run preview в терминале для диагностики.", 48, "OpenAPI Types Tools"
    WScript.Quit
  End If
End If

' --app даёт окно без вкладок и адресной строки без установки PWA.
' Путь из App Paths, а не `start chrome`: start ищет только в PATH и молча ничего не открывает.
Dim chrome
chrome = ""
On Error Resume Next
chrome = sh.RegRead("HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe\")
On Error GoTo 0
If chrome = "" Then chrome = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Google\Chrome\Application\chrome.exe"
If Not fs.FileExists(chrome) Then
  MsgBox "Chrome не найден — установите Chrome или поправьте путь в scripts\serve-preview.vbs.", 48, "OpenAPI Types Tools"
  WScript.Quit
End If
sh.Run """" & chrome & """ --app=http://localhost:4173", 0, False
