using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Windows.Forms;
using System.ComponentModel;
using System.Text;

[assembly:AssemblyTitle("Raiku Setup")]
[assembly:AssemblyProduct("Raiku")]
[assembly:AssemblyCompany("Raiku")]

internal static class Setup {
    static readonly Assembly Self = Assembly.GetExecutingAssembly();
    static readonly string VersionName = Self.GetName().Version.ToString(3);
    static readonly string Target = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Raiku", VersionName);
    static string Hash(string file) {
        using (var hash = SHA256.Create())
        using (var input = File.OpenRead(file))
            return BitConverter.ToString(hash.ComputeHash(input)).Replace("-","").ToLowerInvariant();
    }

    static void Validate(string folder) {
        using (var manifest = new StreamReader(Self.GetManifestResourceStream("Raiku.Files"))) {
            string line;
            while ((line = manifest.ReadLine()) != null) {
                string relative = line.Substring(66);
                string file = Path.Combine(folder,relative);
                if (!File.Exists(file) || Hash(file) != line.Substring(0,64))
                    throw new InvalidDataException("File check failed for " + relative);
            }
        }
    }
    static string Quoted(string x) { return "\"" + x + "\""; }

    // The verify-only path uses a fresh temporary directory. It never launches
    // the assistant, writes a shortcut or accesses the existing profile.
    static void Extract(bool verifyOnly, Action<string> status) {
        string parent = verifyOnly ? Path.GetTempPath() : Path.GetDirectoryName(Target);
        if (!verifyOnly && Directory.Exists(Target)) {
            status("Checking the existing installation...");
            Validate(Target);
            return;
        }
        string staging = Path.Combine(parent, "Raiku-setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        try {
            string archive = Path.Combine(staging, "Raiku.7z");
            string app = Path.Combine(staging, "Application");
            Directory.CreateDirectory(app);
            status("Checking the installation package...");
            using (var source = Self.GetManifestResourceStream("Raiku.Archive"))
            using (var output = File.Create(archive)) source.CopyTo(output);
            if (Hash(archive) != BuildInfo.SHA256) throw new InvalidDataException("The Raiku download is incomplete or damaged.");
            status("Unpacking Raiku and the offline speech models...");
            string tar = Path.Combine(Environment.SystemDirectory, "tar.exe");
            if (!File.Exists(tar)) throw new FileNotFoundException("Windows tar.exe is required to unpack this build.");
            var info = new ProcessStartInfo(tar,"-xf " + Quoted(archive) + " -C " + Quoted(app)) {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, WorkingDirectory = staging
            };
            using (var process = Process.Start(info)) {
                string error = process.StandardError.ReadToEnd();
                process.WaitForExit();
                if (process.ExitCode != 0) throw new Exception("Windows could not unpack the application. " + error);
            }
            status("Verifying the installed files...");
            Validate(app);
            if (!verifyOnly) Directory.Move(app,Target);
        } finally {
            // Only discard this invocation's randomly named staging directory.
            if (String.Equals(Path.GetFullPath(Path.GetDirectoryName(staging)).TrimEnd('\\'),Path.GetFullPath(parent).TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)
                && Path.GetFileName(staging).StartsWith("Raiku-setup-") && Directory.Exists(staging)) {
                try { Directory.Delete(staging,true); } catch (IOException) { }
            }
        }
    }

    // The optional offline adapter must be the exact pinned Qwen3.5 vision
    // component. Never open an arbitrary model or overwrite an existing one.
    static readonly string VisionSource = Path.Combine(Path.GetDirectoryName(Self.Location), "mmproj-F16.gguf");
    static readonly string VisionTarget = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Raiku", "models", "mmproj-F16.gguf");
    static void InstallVision() {
        const string expected = "cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864";
        if (File.Exists(VisionTarget)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(VisionTarget));
        string tmp = VisionTarget + "." + Guid.NewGuid().ToString("N") + ".part";
        try {
            File.Copy(VisionSource,tmp,false);
            if (Hash(tmp)!=expected) throw new InvalidDataException("Qwen vision adapter checksum failed. Remove the adapter next to Setup and retry.");
            File.Move(tmp,VisionTarget);
        } finally {
            if(File.Exists(tmp))File.Delete(tmp);
        }
    }

    static void Shortcut(Environment.SpecialFolder folder) {
        string dir = Environment.GetFolderPath(folder);
        if (String.IsNullOrEmpty(dir)) return;
        string link = Path.Combine(dir, "Raiku.lnk");
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic item = shell.CreateShortcut(link);
        if (File.Exists(link) && !((string)item.TargetPath).StartsWith(Path.GetDirectoryName(Target) + "\\", StringComparison.OrdinalIgnoreCase)) {
            link = Path.Combine(dir, "Raiku " + VersionName + ".lnk");
            if(File.Exists(link)) return;
            item = shell.CreateShortcut(link);
        }
        item.TargetPath = Path.Combine(Target, "Raiku.exe");
        item.WorkingDirectory = Target;
        item.Arguments = "";
        item.Description = "Raiku desktop assistant";
        item.IconLocation = Path.Combine(Target,"Raiku.exe") + ",0";
        item.Save();
    }
    [STAThread]
    static int Main(string[] args) {
        if (args.Length == 1 && args[0] == "--verify") {
            try { Extract(true, Console.WriteLine); return 0; }
            catch (Exception error) { Console.Error.WriteLine(error); return 1; }
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        int result = 1;
        var win = new Form {
            Text = "Raiku " + VersionName, ClientSize = new Size(490,266),
            Font = new Font("Segoe UI",10), FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false, MinimizeBox = true, StartPosition = FormStartPosition.CenterScreen,
            BackColor=Color.FromArgb(12,25,38), ForeColor=Color.White, AutoScaleMode=AutoScaleMode.Dpi,
            Icon=Icon.ExtractAssociatedIcon(Self.Location)
        };
        var title = new Label { Text = "Install Raiku " + VersionName, Left=24, Top=19, Height=40, Width=445,
            Font=new Font("Segoe UI",16,FontStyle.Bold),ForeColor=Color.FromArgb(95,216,255) };
        var body = new Label { Left=25, Top=65, Width=440, Height=118,
            Text = "Quit Jarvis from its tray menu first. Raiku installs for your Windows account and adds desktop and Start menu shortcuts.\r\n\r\nOn first launch it copies your preferences, memory and learned tasks. Your Jarvis files stay in place." };
        var bar = new ProgressBar {Left=27,Top=181,Width=436,Height=7,Style=ProgressBarStyle.Marquee, Visible=false};
        var next = new Button { Text="Install", Left=332,Top=207,Width=130,Height=36, FlatStyle=FlatStyle.Flat, ForeColor=Color.Black, BackColor=title.ForeColor };
        var exit = new Button { Text="Cancel", Left=205,Top=207,Width=115,Height=36,FlatStyle=FlatStyle.Flat };
        win.Controls.AddRange(new Control[]{ title,body,bar,next,exit });
        bool done=false, working=false;
        win.FormClosing+=(s,e)=>{if(working)e.Cancel=true;};
        exit.Click+=(s,e)=>win.Close();
        var worker=new BackgroundWorker {WorkerReportsProgress=true};
        worker.DoWork+=(s,e)=>{
            Extract(false, text=>worker.ReportProgress(0,text));
            if (File.Exists(VisionSource) && !File.Exists(VisionTarget)) {
                worker.ReportProgress(0,"Verifying the Qwen vision adapter...");
                InstallVision();
            }
        };
        worker.ProgressChanged+=(s,e)=>body.Text=(string)e.UserState;
        worker.RunWorkerCompleted+=(s,e)=>{
            working=false; bar.Visible=false; next.Enabled=exit.Enabled=true;
            if (e.Error!=null) {
                title.Text="Setup could not finish";
                body.Text=e.Error.Message;
                next.Text="Retry";
                return;
            }
            result=0; done=true; title.Text="Raiku is ready";
            next.Text="Open Raiku"; exit.Text="Close";
            body.Text="Press Alt+J to open the panel. Say “Hey Raiku” when Wake is on.\r\n\r\n" + Target;
            try { Shortcut(Environment.SpecialFolder.Programs); Shortcut(Environment.SpecialFolder.DesktopDirectory); }
            catch (Exception) { body.Text="Raiku installed, but Windows couldn't create both shortcuts. Open Raiku.exe here.\r\n\r\n" + Target; }
        };
        next.Click+=(s,e)=>{
            if(Process.GetProcessesByName("Jarvis").Length>0 || Process.GetProcessesByName("Raiku").Length>0) {
                MessageBox.Show(win,"Quit Jarvis or Raiku from the tray menu and try again.","Close the running assistant");
                return;
            }
            if(done) {
                try { Process.Start(new ProcessStartInfo(Path.Combine(Target,"Raiku.exe")) {WorkingDirectory=Target}); win.Close(); }
                catch(Exception err) {MessageBox.Show(win,err.Message,"Could not launch Raiku");}
                return;
            }
            working=true; next.Enabled=exit.Enabled=false; bar.Visible=true; title.Text="Installing Raiku";
            worker.RunWorkerAsync();
        };
        if (File.Exists(VisionSource) && !File.Exists(VisionTarget))
            body.Text += "\r\nIncludes the local Qwen vision adapter (672 MB).";
        win.CancelButton=exit;
        Application.Run(win);
        return result;
    }
}
