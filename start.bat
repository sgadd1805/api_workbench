@echo off
cd /d "%~dp0"
rem The second folder came with the file editor: installs from before it need it too.
if not exist node_modules\@codemirror\view call npm install
npm start
