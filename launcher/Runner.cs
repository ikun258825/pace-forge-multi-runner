using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Threading;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using System.Windows.Shapes;
using Path=System.IO.Path;
using Obj=System.Collections.Generic.Dictionary<string, object>;

namespace PaceForgeLaunch {
  sealed class Runner {
    const string Title = "Pace Forge · 一键运行";
    const string MutexName = @"Local\PaceForgeDailyLauncher_v1";
    static readonly string Dir=AppDomain.CurrentDomain.BaseDirectory;
    static readonly Encoding Utf8=new UTF8Encoding(false);
    readonly JavaScriptSerializer json=new JavaScriptSerializer {MaxJsonLength=8388608};
    readonly DispatcherTimer timer=new DispatcherTimer { Interval=TimeSpan.FromSeconds(1) };
    readonly bool snapshot;
    readonly Window win;
    readonly TextBlock headline,hint,connection,date,note;
    readonly Ellipse dot;
    readonly ComboBox accounts;
    readonly Button start,plan,stop,refresh,receipt,readRecords;
    Window dialog;
    bool checking;
    readonly TextBox log;
    bool initialAuto, busy, loading, closing, stopping, ready, strict, available;
    int remaining;
    Process child;
    string guidance="", node;
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd,int mode);
    [STAThread]
    public static int Main(string[] argv) {
      bool snap=argv.Contains("--snapshot");
      bool first;
      using(var mutex=new Mutex(true,MutexName,out first)) {
        if(!first) {
          var h=FindWindow(null,Title);
          if(h!=IntPtr.Zero){ShowWindow(h,9);SetForegroundWindow(h);}
          return 0;
        }
        try {
          var app=new Application();
          var ui=new Runner(argv.Contains("--auto"),snap);
          return app.Run(ui.win);
        } catch(Exception e) {
          if(snap) File.WriteAllText(Path.Combine(Dir,"launcher","ui-error.txt"),e.ToString(),Utf8);
          else MessageBox.Show("无法打开运行窗口。\n"+e.Message,Title,MessageBoxButton.OK,MessageBoxImage.Warning);
          return 1;
        } finally {mutex.ReleaseMutex();}
      }
    }
    T Element<T>(string id) where T:class{return (T)win.FindName(id);}
    Runner(bool auto,bool snap) {
      snapshot=snap;
      initialAuto=auto;
      using(Stream s=Assembly.GetExecutingAssembly().GetManifestResourceStream("Panel.xaml")) {
        win=(Window)XamlReader.Load(s);
      }
      if(snapshot) {
        win.WindowStartupLocation=WindowStartupLocation.Manual;
        win.Left=-30000;
        win.Top=-30000;
        win.ShowInTaskbar=false;
        win.ShowActivated=false;
      }
      headline=Element<TextBlock>("Headline");
      hint=Element<TextBlock>("Hint");
      date=Element<TextBlock>("Date");
      connection=Element<TextBlock>("Connection");
      dot=Element<Ellipse>("Dot");
      accounts=Element<ComboBox>("Scope");
      start=Element<Button>("Run");
      plan=Element<Button>("Plan");
      stop=Element<Button>("Stop");
      receipt=Element<Button>("Receipt");
      readRecords=Element<Button>("ReadRecords");
      refresh=Element<Button>("Refresh");
      note=Element<TextBlock>("Note");
      log=Element<TextBox>("Output");
      start.Click+=(s,e)=>Launch(false);
      plan.Click+=(s,e)=>Launch(true);
      plan.PreviewMouseLeftButtonDown+=(s,e)=>Disarm();
      stop.PreviewMouseLeftButtonDown+=(s,e)=>{if(timer.IsEnabled){Disarm();e.Handled=true;}};
      stop.Click+=(s,e)=>Cancel();
      refresh.Click+=(s,e)=>{Disarm();Inspect();};
      readRecords.PreviewMouseLeftButtonDown+=(s,e)=>Disarm();
      readRecords.Click+=(s,e)=>{
        Disarm();
        if(snapshot||busy||loading||!available)return;
        checking=true;busy=true;stopping=false;SetButtons();
        headline.Text="正在检查当前账号的记录";
        hint.Text="仅查询原生控制台当前账号的记录和汇总，不切换账号、不预检、不提交。";
        Write(hint.Text);Begin("records");
      };
      receipt.Click+=(s,e)=>{
        Disarm();
        string p=Path.Combine(Dir,"submissions");
        if(!Directory.Exists(p)){Write("暂时没有回执。预检或运行后，回执会按日期保存在 submissions 文件夹。");return;}
        try{Process.Start(new ProcessStartInfo(p){UseShellExecute=true});}
        catch{Write("请在程序目录里打开 submissions 文件夹。");}
      };
      accounts.DropDownOpened+=(s,e)=>Disarm();
      accounts.SelectionChanged+=(s,e)=>{if(ready && !loading)Disarm();};
      win.PreviewKeyDown+=(s,e)=>{if(e.Key==System.Windows.Input.Key.Escape){Cancel();e.Handled=true;}};
      win.Closing+=(s,e)=>{
        if(busy){closing=true;e.Cancel=true;Cancel();}
        else {timer.Stop();closing=true;}
      };
      timer.Tick+=(s,e)=>{
        if(--remaining<=0) {timer.Stop();Launch(false);}
        else ShowTimer();
      };
      win.ContentRendered+=(s,e)=>{ if(!loading && !ready && node==null)Inspect(); };
    }
    void Write(string text) {
      log.AppendText(DateTime.Now.ToString("HH:mm:ss")+"    "+text.Trim()+Environment.NewLine);
      if(log.Text.Length>160000)log.Text=log.Text.Substring(log.Text.Length-100000);
      log.ScrollToEnd();
    }
    void ShowTimer() {
      headline.Text=remaining+" 秒后自动运行";
      hint.Text="提交前有提醒会暂停等你决定。点“检查记录”可以只查询当前账号，不会提交。";
      start.Content="立即运行";stop.Content="取消倒计时";stop.IsEnabled=true;
    }
    void Disarm() {
      if(!timer.IsEnabled)return;
      timer.Stop();
      headline.Text="已取消自动运行";
      hint.Text="可以选择账号后手动运行，或使用“仅预检”检查计划。";
      Write("已取消倒计时，没有发起提交。");
      SetButtons();
    }
    void SetButtons() {
      bool idle=ready && !busy && !loading;
      accounts.IsEnabled=idle;
      start.IsEnabled=idle && !strict && available;
      start.Content=busy?"运行中…":"一键运行";
      plan.IsEnabled=idle && available;
      readRecords.IsEnabled=idle && available;
      stop.Content=stopping?"停止中…":"安全停止";
      stop.IsEnabled=busy && !stopping;
      refresh.IsEnabled=!busy && !loading;
    }
    void Inspect() {
      if(busy||loading)return;
      ready=false;loading=true;
      accounts.Items.Clear();
      SetButtons();
      connection.Text="检查桌面控制台";
      dot.Fill=Brushes.Orange;
      headline.Text="正在读取配置…";
      hint.Text="正在核对启用账号和桌面程序的启动来源。";
      node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
      if(!File.Exists(node)) node=Path.Combine(Dir,"node.exe");
      Write("检查本机环境和账号配置。");
      Begin("overview");
    }
    void Loaded(Obj result) {
      accounts.Items.Clear();
      var rows=((System.Collections.IEnumerable)result["accounts"]).Cast<Obj>().ToList();
      var blocked=rows.Where(a=>(bool)a["guarded"]).Select(a=>(string)a["name"]).ToArray();
      var grants=rows.Where(a=>(bool)a["authorized"]).Select(a=>(string)a["name"]).ToArray();
      accounts.Items.Add(new ComboBoxItem {Content="全部启用账号（"+rows.Count+"）",Tag="all"});
      foreach(var a in rows) {
        accounts.Items.Add(new ComboBoxItem {Content=a["name"]+"   ·   "+a["runs"]+" 次"+((bool)a["guarded"]?"   ·   有标记":""),Tag=a["id"]});
      }
      accounts.SelectedIndex=0;
      strict=(bool)result["strict"];available=(bool)result["available"];ready=true;
      date.Text="上海日期   "+result["date"];
      note.Text="已启用 "+rows.Count+" 个账号   ·   已停用 "+result["disabled"]+" 个";
      dot.Fill=available?new SolidColorBrush(Color.FromRgb(69,225,182)):Brushes.Orange;
      connection.Text=available?"桌面进程已确认  ·  "+result["port"]:"控制台未就绪";
      guidance=available?"启动任务时会再次核对版本和账号。选择“仅预检”不会提交记录。":result["notice"].ToString();
      headline.Text=available?"可以开始运行":"请先检查桌面控制台";
      hint.Text=guidance;
      Write("本次启用  "+String.Join("、",rows.Select(a=>(string)a["name"])));
      if(blocked.Length>0) Write("注意  "+String.Join("、",blocked)+" 有历史标记。预检合格后需单独确认，未选择不会提交。");
      if(grants.Length>0)Write("配置含临时闸门授权  "+String.Join("、",grants)+"。");
      if(!available)Write("从资源管理器双击原生控制台，待窗口加载后点“重新检测”。");
      if(strict){headline.Text="已禁止自动提交";hint.Text="当前配置要求绝对零告警，只能使用预检。";}
      SetButtons();
      if(initialAuto && available && !strict){
        remaining=8;ShowTimer();
        if(!snapshot)timer.Start();
      }
      initialAuto=false;
    }
    void Launch(bool onlyPlan) {
      if(snapshot||busy||loading||!available||!ready||(!onlyPlan && strict))return;
      var item=accounts.SelectedItem as ComboBoxItem;
      if(item==null)return;
      timer.Stop();busy=true;stopping=false;SetButtons();
      headline.Text=onlyPlan?"正在预检":"正在运行";
      hint.Text=onlyPlan?"不会提交或改动闸门。预检结束后会尝试切回原账号。":"请勿切换控制台账号。按“安全停止”会等待当前请求结束并恢复设置。";
      Write((onlyPlan?"开始预检    ":"开始运行    ")+item.Content);
      Begin((onlyPlan?"plan ":"run ")+(string)item.Tag+" interactive");
    }
    Window NewDialog(Obj data) {
      Window w;
      using (var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("Decision.xaml")) {
        w=(Window)XamlReader.Load(s);
      }
      w.Resources=win.Resources;
      w.Owner=win;
      ((TextBlock)w.FindName("Subject")).Text=data["name"]+"   ·   "+data["meters"]+" 米   ·   "+data["minutes"]+" 分钟";
      ((TextBlock)w.FindName("Details")).Text="已用 "+data["used"]+" 米 / 当日上限 "+data["cap"]+" 米   ·   预检已通过";
      var reasons=((System.Collections.IEnumerable)data["warnings"]).Cast<object>().Select(v=>"•  "+v.ToString());
      ((TextBlock)w.FindName("Reasons")).Text=String.Join("\n",reasons);
      var grant=(CheckBox)w.FindName("Grant");
      var confirm=(Button)w.FindName("Submit");
      var skip=(Button)w.FindName("Skip");
      var halt=(Button)w.FindName("Halt");
      bool permission=(bool)data["requireGrant"];
      w.Tag="stop";
      if(permission){
        grant.Visibility=Visibility.Visible;
        confirm.IsEnabled=false;
        grant.Checked+=(s,e)=>confirm.IsEnabled=true;
        grant.Unchecked+=(s,e)=>confirm.IsEnabled=false;
      }
      skip.Click+=(s,e)=>{w.Tag="skip";w.DialogResult=true;};
      confirm.Click+=(s,e)=>{
        if(permission && grant.IsChecked!=true)return;
        w.Tag=permission?"submit-with-grant":"submit";w.DialogResult=true;
      };
      w.ContentRendered+=(s,e)=>halt.Focus();
      return w;
    }
    void Decide(Process p,Obj data) {
      if(p!=child||stopping||closing||!busy||snapshot)return;
      headline.Text="等待你确认，本条尚未提交";
      hint.Text="不选择就不会提交。确认后还会复核账号、今日记录和可用额度。";
      Write(data["name"]+" 有提交前提醒，任务已暂停。");
      try {
        dialog=NewDialog(data);
        var answer=dialog.ShowDialog();
        string choice=answer==true?(string)dialog.Tag:"stop";
        if(child!=p || stopping || p.HasExited)return;
        var line=Utf8.GetBytes("decision "+(string)data["key"]+" "+choice+"\n");
        var pipe=p.StandardInput.BaseStream;
        pipe.Write(line,0,line.Length);pipe.Flush();
        bool yes=choice.StartsWith("submit",StringComparison.Ordinal);
        headline.Text=yes?"正在复核提交条件":choice=="skip"?"已跳过此账号":"正在停止";
        hint.Text=yes?"仅本条获得确认。若账号、日期、额度或记录变化，将停止提交。":"本条未提交。";
        Write(headline.Text);
      }catch{Write("未能完成确认，已请求停止。");Cancel();}
      finally {dialog=null;}
    }
    void Cancel() {
      if(timer.IsEnabled){Disarm();return;}
      if(!busy || stopping)return;
      stopping=true;
      SetButtons();
      headline.Text="正在安全停止";
      hint.Text="等待已发出的请求结束并恢复设置。请不要强制关闭窗口。";
      try {
        if(child!=null && !child.HasExited){
          var pipe=child.StandardInput.BaseStream;
          var message=Utf8.GetBytes("stop\n");
          pipe.Write(message,0,message.Length);
          pipe.Flush();
          child.StandardInput.Close();
        }
      }
      catch { Write("正在等待任务报告最终状态。"); }
    }
    void Dispatch(Action action) {
      if(!win.Dispatcher.HasShutdownStarted)win.Dispatcher.BeginInvoke(action);
    }
    void Begin(string args) {
      if(!File.Exists(node) || !File.Exists(Path.Combine(Dir,"launcher","desktop.mjs"))) {
        End(null,"未找到 Node.js 或启动文件，请确认程序已经完整解压。");return;
      }
      var psi=new ProcessStartInfo(node,"launcher\\desktop.mjs "+args){
        UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Dir,RedirectStandardInput=true,
        RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Utf8,StandardErrorEncoding=Utf8};
      try {
        var p=new Process{StartInfo=psi};
        child=p;p.Start();
        p.ErrorDataReceived+=(o,e)=>{};
        p.BeginErrorReadLine();
        ThreadPool.QueueUserWorkItem(delegate {
          Obj final=null;
          string error=null;
          try {
            string line;
            while((line=p.StandardOutput.ReadLine())!=null){
              var obj=json.Deserialize<Obj>(line);
              if((string)obj["kind"]=="log"){
                string msg=(string)obj["line"];
                Dispatch(()=>Write(msg));
              }else if((string)obj["kind"]=="decision"){
                var request=obj;
                Dispatch(()=>Decide(p,request));
              }else final=obj;
            }
            p.WaitForExit();
          }catch {error="未能读取任务结果。请检查回执和控制台设置，不要直接重试。";}
          Dispatch(()=>End(final,error));
        });
      } catch {End(null,"无法启动 Node.js，请检查程序目录与安装路径。");}
    }
    void End(Obj result,string error) {
      bool wasInspect=loading;
      bool wasCheck=checking;
      checking=false;
      busy=false;loading=false;stopping=false;
      if(child!=null){child.Dispose();child=null;}
      if(dialog!=null && dialog.IsVisible)dialog.Close();
      SetButtons();
      if(result!=null && (string)result["kind"]=="failure")error=(string)result["message"];
      if(error!=null || result==null){
        initialAuto=false;
        headline.Text=wasInspect?"检查未通过":wasCheck?"记录暂时无法读取":"任务已停止";
        if(result!=null && result.ContainsKey("stopped") && (bool)result["stopped"])headline.Text="已按要求停止";
        var detail=error??"任务没有返回结果。请检查回执与控制台状态。";
        if(detail.Contains("业务响应不是合法 JSON") || detail.Contains("今日汇总查询失败")){
          headline.Text=wasCheck?"当前账号的记录暂时不可读":"记录查询异常，任务已停止";
          Write("控制台进程可访问，但无法核对今日记录。请先在原生控制台确认记录列表能正常打开。");
        }
        hint.Text=detail.Length>95?detail.Substring(0,92)+"…":detail;
        Write(detail);
        if(wasInspect)connection.Text="检查未完成";
        if(snapshot){Application.Current.Shutdown(2);return;}
      } else if(wasInspect) {
        Loaded(result);
        if(snapshot) {
          win.Dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle,new Action(Capture));
        }
      } else {
        headline.Text=(bool)result["review"]?"本轮结束，有项目需核对":"本轮已完成";
        if(wasCheck)headline.Text="记录查询正常";
        if((bool)result["stopped"])headline.Text="已按要求停止";
        hint.Text=(string)result["message"];Write(hint.Text);
      }
      if(closing)win.Close();
    }
    void Capture() {
      var panel=(FrameworkElement)win.Content;
      panel.UpdateLayout();
      var img=new RenderTargetBitmap((int)panel.ActualWidth,(int)panel.ActualHeight,96,96,PixelFormats.Pbgra32);
      img.Render(panel);
      var encoder=new PngBitmapEncoder();
      encoder.Frames.Add(BitmapFrame.Create(img));
      using(Stream f=File.Create(Path.Combine(Dir,"launcher","preview.png")))encoder.Save(f);
      Application.Current.Shutdown(0);
    }
  }
}
