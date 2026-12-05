using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace VaultSpace.Windows
{
    public sealed class LauncherSettings
    {
        public string DataDirectory { get; set; }
        public int Port { get; set; }
        public bool PhoneAccess { get; set; }
        public string PhoneAddress { get; set; }
        public LauncherSettings() { DataDirectory = @"D:\oiqbcnloaskbcjwhdjkmc\Project\VaultSpace\vaultspace-data"; Port = 43127; PhoneAccess = true; }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            bool smoke = Array.IndexOf(args, "--smoke-test") >= 0;
            bool quit = Array.IndexOf(args, "--quit") >= 0;
            string baseDirectory = AppDomain.CurrentDomain.BaseDirectory;
            LauncherSettings settings = null;
            try
            {
                string config = Path.Combine(baseDirectory, "launcher.json");
                settings = File.Exists(config)
                    ? new JavaScriptSerializer().Deserialize<LauncherSettings>(File.ReadAllText(config))
                    : new LauncherSettings();
                if (settings == null) throw new Exception("Invalid launcher.json.");
                for (int i = 0; i < args.Length; i++)
                {
                    if (args[i] == "--data-dir" && i + 1 < args.Length) settings.DataDirectory = args[++i];
                    else if (args[i] == "--port" && i + 1 < args.Length) settings.Port = Int32.Parse(args[++i]);
                }
                if (!Path.IsPathRooted(settings.DataDirectory)) throw new Exception("Use an absolute data directory on D:.");
                settings.DataDirectory = Path.GetFullPath(settings.DataDirectory);
                if (!String.Equals(Path.GetPathRoot(settings.DataDirectory), @"D:\", StringComparison.OrdinalIgnoreCase))
                    throw new Exception("VaultSpace requires a data directory on D:. It will never fall back to C:.");
                if (settings.Port < 1024 || settings.Port > 65535) throw new Exception("Choose a port from 1024 to 65535.");
                if (!Directory.Exists(@"D:\")) throw new Exception("The D: drive is unavailable. Reconnect it and try again.");
                string identity;
                using (SHA256 sha = SHA256.Create())
                    identity = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(settings.DataDirectory.TrimEnd('\\').ToUpperInvariant()))).Replace("-", "").Substring(0, 24);
                bool first;
                using (Mutex mutex = new Mutex(true, @"Local\VaultSpace-" + identity, out first))
                using (EventWaitHandle open = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\VaultSpaceOpen-" + identity))
                using (EventWaitHandle stop = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\VaultSpaceQuit-" + identity))
                {
                    if (!first || quit)
                    {
                        if (quit) stop.Set(); else open.Set();
                        return 0;
                    }
                    try
                    {
                        Application.EnableVisualStyles();
                        Application.SetCompatibleTextRenderingDefault(false);
                        using (VaultProcess server = new VaultProcess(baseDirectory, settings))
                        {
                            server.Start();
                            if (smoke) return 0;
                            using (TrayContext tray = new TrayContext(server, settings, open, stop))
                                Application.Run(tray);
                        }
                    }
                    finally { mutex.ReleaseMutex(); }
                }
                return 0;
            }
            catch (Exception error)
            {
                if (smoke) Console.Error.WriteLine(error.ToString());
                if (!smoke) MessageBox.Show(error.Message, "VaultSpace could not start", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }
    }

    internal sealed class VaultProcess : IDisposable
    {
        private readonly string baseDirectory;
        private readonly LauncherSettings settings;
        private Process process;
        private IntPtr job;
        private readonly StringBuilder diagnostics = new StringBuilder();
        public string Url { get { return "http://127.0.0.1:" + settings.Port; } }
        public bool HasExited { get { return process == null || process.HasExited; } }

        public VaultProcess(string baseDirectory, LauncherSettings settings)
        { this.baseDirectory = baseDirectory; this.settings = settings; }

        public void Start()
        {
            string node = Path.Combine(baseDirectory, "runtime", "node.exe");
            string application = Path.Combine(baseDirectory, "app");
            if (!File.Exists(node) || !File.Exists(Path.Combine(application, "server.js")))
                throw new Exception("The application package is incomplete. Keep VaultSpace.exe together with its app and runtime folders.");

            // Reserve/check the fixed local origin; never open an unrelated service.
            TcpListener probe = new TcpListener(IPAddress.Loopback, settings.Port);
            try { probe.Start(); }
            catch (SocketException) { throw new Exception("Port " + settings.Port + " is in use. Close the other application or change Port in launcher.json."); }
            finally { probe.Stop(); }
            Directory.CreateDirectory(settings.DataDirectory);
            string temporary = Path.Combine(settings.DataDirectory, "runtime", "temp");
            Directory.CreateDirectory(temporary);

            ProcessStartInfo start = new ProcessStartInfo(node, "local-server.mjs");
            start.WorkingDirectory = application;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.WindowStyle = ProcessWindowStyle.Hidden;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            // Never inherit cloud credentials, deployment detection, preload hooks,
            // or the developer's vault path into this local application.
            string[] remove = {
                "DATABASE_URL", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "NEXT_PUBLIC_APP_URL",
                "VAULTSPACE_DEPLOYMENT", "VERCEL", "NETLIFY", "AWS_LAMBDA_FUNCTION_NAME",
                "AWS_EXECUTION_ENV", "K_SERVICE", "RAILWAY_PROJECT_ID", "RENDER_SERVICE_ID",
                "FLY_APP_NAME", "WEBSITE_INSTANCE_ID", "NODE_OPTIONS", "NODE_PATH",
                "VAULTSPACE_WINDOWS_BUILD", "OEMBED_PROVIDERS_URL"
            };
            foreach (string name in new List<string>(start.EnvironmentVariables.KeysAsStrings()))
                if (name.StartsWith("R2_", StringComparison.OrdinalIgnoreCase) || name.StartsWith("AWS_", StringComparison.OrdinalIgnoreCase))
                    start.EnvironmentVariables.Remove(name);
            foreach (string name in remove) start.EnvironmentVariables.Remove(name);
            start.EnvironmentVariables["NODE_ENV"] = "production";
            start.EnvironmentVariables["HOSTNAME"] = "127.0.0.1";
            start.EnvironmentVariables["PORT"] = settings.Port.ToString();
            start.EnvironmentVariables["VAULTSPACE_MODE"] = "local";
            start.EnvironmentVariables["VAULTSPACE_HOME"] = settings.DataDirectory;
            start.EnvironmentVariables["VAULTSPACE_PHONE_ACCESS"] = settings.PhoneAccess ? "1" : "0";
            start.EnvironmentVariables["VAULTSPACE_PHONE_ADDRESS"] = settings.PhoneAddress ?? "";
            start.EnvironmentVariables["VAULTSPACE_PHONE_PORT"] = (settings.Port + 1).ToString();
            start.EnvironmentVariables["NEXT_TELEMETRY_DISABLED"] = "1";
            start.EnvironmentVariables["TEMP"] = temporary;
            start.EnvironmentVariables["TMP"] = temporary;
            job = Native.CreateKillOnCloseJob();
            process = new Process();
            process.StartInfo = start;
            process.OutputDataReceived += Capture;
            process.ErrorDataReceived += Capture;
            process.Start();
            if (!Native.AssignProcessToJobObject(job, process.Handle))
                throw new Exception("Windows could not attach the local server to its launcher. Error " + Marshal.GetLastWin32Error());
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();

            DateTime deadline = DateTime.UtcNow.AddSeconds(60);
            while (DateTime.UtcNow < deadline)
            {
                if (process.HasExited) throw new Exception("The local server stopped during startup.\n" + ErrorDetails());
                try
                {
                    HttpWebRequest request = (HttpWebRequest)WebRequest.Create(Url + "/api/vault");
                    request.Proxy = null;
                    request.Timeout = 1200;
                    request.ReadWriteTimeout = 1200;
                    using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                    using (StreamReader reader = new StreamReader(response.GetResponseStream()))
                    {
                        Dictionary<string, object> status = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
                        if (response.StatusCode == HttpStatusCode.OK && status.ContainsKey("mode")) return;
                    }
                }
                catch (WebException) { }
                Thread.Sleep(150);
            }
            throw new Exception("VaultSpace did not start within 60 seconds.\n" + ErrorDetails());
        }

        private void Capture(object sender, DataReceivedEventArgs args)
        {
            if (args.Data == null) return;
            // Startup diagnostics stay in memory; file names and URLs are not logged to disk.
            lock (diagnostics)
            {
                diagnostics.AppendLine(args.Data);
                if (diagnostics.Length > 4000) diagnostics.Remove(0, diagnostics.Length - 4000);
            }
        }
        public string ErrorDetails() { lock (diagnostics) return diagnostics.ToString(); }
        public void OpenBrowser() { Process.Start(new ProcessStartInfo(Url + "/login") { UseShellExecute = true }); }
        public void Dispose()
        {
            if (process != null)
            {
                try { if (!process.HasExited) process.Kill(); process.WaitForExit(5000); }
                catch (InvalidOperationException) { }
                finally { process.Dispose(); process = null; }
            }
            if (job != IntPtr.Zero) { Native.CloseHandle(job); job = IntPtr.Zero; }
        }
    }

    internal sealed class TrayContext : ApplicationContext
    {
        private readonly NotifyIcon tray;
        private readonly System.Windows.Forms.Timer timer;
        private readonly VaultProcess server;
        private readonly Icon icon;
        public TrayContext(VaultProcess server, LauncherSettings settings, EventWaitHandle open, EventWaitHandle stop)
        {
            this.server = server;
            string iconPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "VaultSpace.ico");
            icon = File.Exists(iconPath) ? new Icon(iconPath) : (Icon)SystemIcons.Application.Clone();
            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Items.Add("Open VaultSpace", null, delegate { Open(); });
            menu.Items.Add("Connect phone (Settings > Security)", null, delegate { Process.Start(new ProcessStartInfo(server.Url + "/settings?section=security") { UseShellExecute = true }); });
            menu.Items.Add("Open data folder (D:)", null, delegate { Process.Start(new ProcessStartInfo(settings.DataDirectory) { UseShellExecute = true }); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quit and lock vault", null, delegate { ExitThread(); });
            tray = new NotifyIcon { Icon = icon, Text = "VaultSpace - local vault", ContextMenuStrip = menu, Visible = true };
            tray.DoubleClick += delegate { Open(); };
            timer = new System.Windows.Forms.Timer { Interval = 400 };
            timer.Tick += delegate
            {
                if (stop.WaitOne(0)) { ExitThread(); return; }
                if (server.HasExited)
                {
                    MessageBox.Show("The local server stopped. Open VaultSpace again to restart it.\n" + server.ErrorDetails(), "VaultSpace", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    ExitThread(); return;
                }
                if (open.WaitOne(0)) Open();
            };
            timer.Start();
            Open();
        }
        private void Open()
        {
            try { server.OpenBrowser(); }
            catch (Exception error) { MessageBox.Show("Open " + server.Url + " in your browser.\n" + error.Message, "VaultSpace"); }
        }
        protected override void ExitThreadCore()
        {
            timer.Stop();
            tray.Visible = false;
            server.Dispose();
            base.ExitThreadCore();
        }
        protected override void Dispose(bool disposing)
        {
            if (disposing) { timer.Dispose(); tray.ContextMenuStrip.Dispose(); tray.Dispose(); icon.Dispose(); }
            base.Dispose(disposing);
        }
    }

    internal static class EnvironmentExtensions
    {
        public static IEnumerable<string> KeysAsStrings(this System.Collections.Specialized.StringDictionary variables)
        { foreach (string key in variables.Keys) yield return key; }
    }

    internal static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct BasicLimits
        {
            public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct IoCounters { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimits
        {
            public BasicLimits BasicLimitInformation;
            public IoCounters IoInfo;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits limits, uint length);
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr handle);
        public static IntPtr CreateKillOnCloseJob()
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            ExtendedLimits limits = new ExtendedLimits();
            limits.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))))
            {
                int error = Marshal.GetLastWin32Error();
                if (job != IntPtr.Zero) CloseHandle(job);
                throw new Exception("Windows could not create the server process group. Error " + error);
            }
            return job;
        }
    }
}
