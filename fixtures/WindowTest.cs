// Runs in a new temporary folder with only a mock Node worker and the released EXE.
using System;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using System.Windows.Media;
using System.Windows.Threading;
using System.Threading;
using System.Diagnostics;
using System.Linq;
using System.Text;

class WindowTest {
    static readonly string baseDir=AppDomain.CurrentDomain.BaseDirectory;
    static readonly string report=Path.Combine(baseDir,"result.txt");
    static void Record(string line){File.AppendAllText(report,line+"\n",Encoding.UTF8);}
    [STAThread] public static int Main(string[] args) {
        try {
            if(!File.Exists(Path.Combine(baseDir,"mock-only")) || File.Exists(Path.Combine(baseDir,"config.json"))) return 3;
            string exe=Path.Combine(baseDir,"PaceForgeRunner.exe");
            var entry=Assembly.LoadFrom(exe).EntryPoint;
            int step=0;
            int duplicate=0;
            bool cancel=args.Length>0 && args[0]=="cancel";
            var elapsed=Stopwatch.StartNew();
            long initial=0;
            var dispatcher=Dispatcher.CurrentDispatcher;
            dispatcher.BeginInvoke(DispatcherPriority.Send,new Action(()=>{
                var win=Application.Current.MainWindow;
                win.Left=-25000;win.Top=-23000;win.ShowInTaskbar=false;
            }));
            var tm=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(75)};
            tm.Tick+=(s,e)=>{
                var win=Application.Current.MainWindow;
                string title=((TextBlock)win.FindName("Headline")).Text;
                var stop=(Button)win.FindName("Stop");
                var plan=(Button)win.FindName("Plan");
                if(elapsed.ElapsedMilliseconds>55000){Record("timeout "+title);Environment.Exit(4);}
                if(step==0 && title.Contains("秒后自动运行")){
                    initial=elapsed.ElapsedMilliseconds;
                    Record("armed");
                    if(cancel){
                        stop.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                        step=10;
                    }else{
                        step=1;
                    }
                } else if(step==1 && title=="正在运行" && File.Exists(Path.Combine(baseDir,"started"))){
                    Record("started "+(elapsed.ElapsedMilliseconds-initial));
                    stop.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));step=2;
                } else if(step==2 && title=="已按要求停止"){
                    Record("stopped");step=3;
                    ThreadPool.QueueUserWorkItem(delegate {
                        var second=Process.Start(new ProcessStartInfo(exe,"--auto"){
                          WorkingDirectory=baseDir,UseShellExecute=false,CreateNoWindow=true});
                        bool ok=second.WaitForExit(24000) && second.ExitCode==0;
                        Interlocked.Exchange(ref duplicate,ok?1:-1);
                    });
                } else if(step==3 && Interlocked.CompareExchange(ref duplicate,0,0)!=0){
                    if(duplicate<0){Record("duplicate error");Environment.Exit(5);}
                    Record("duplicate prevented");tm.Stop();win.Close();
                } else if(step==10 && title=="已取消自动运行"){
                    Record("cancelled");
                    ((ComboBox)win.FindName("Scope")).SelectedIndex=1;
                    plan.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));step=11;
                } else if(step==11 && title=="本轮已完成"){
                    Record("planned");step=12;
                    ((Button)win.FindName("ReadRecords")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                } else if(step==12 && title=="记录查询正常"){
                    Record("records");step=13;
                    ((Button)win.FindName("Run")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                } else if(step>=13 && step<=16) {
                    var pop=Application.Current.Windows.OfType<Window>().FirstOrDefault(w=>w.Title=="提交前确认" && w.IsVisible);
                    if(pop==null)return;
                    pop.Left=-26000;pop.Top=-23000;
                    var submit=(Button)pop.FindName("Submit");
                    var skip=(Button)pop.FindName("Skip");
                    var grant=(CheckBox)pop.FindName("Grant");
                    var subject=(TextBlock)pop.FindName("Subject");
                    if(step==13){
                        var content=(FrameworkElement)pop.Content;
                        content.UpdateLayout();
                        var image=new RenderTargetBitmap((int)content.ActualWidth+48,(int)content.ActualHeight+40,96,96,PixelFormats.Pbgra32);
                        var bg=new DrawingVisual();
                        using(var d=bg.RenderOpen()){
                            d.DrawRectangle(Brushes.White,null,new Rect(0,0,image.PixelWidth,image.PixelHeight));
                            d.DrawRectangle(new VisualBrush(content),null,new Rect(24,20,content.ActualWidth,content.ActualHeight));
                        }
                        image.Render(bg);
                        var encoder=new PngBitmapEncoder();
                        encoder.Frames.Add(BitmapFrame.Create(image));
                        using(var file=File.Create(Path.Combine(baseDir,"warning.png")))encoder.Save(file);
                        Record("skip");step=14;
                        skip.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                    }else if(step==14 && subject.Text.Contains("示例乙")){
                        Record("accept");step=15;
                        submit.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                    }else if(step==15 && subject.Text.Contains("示例丙")){
                        if(submit.IsEnabled || !grant.IsVisible){Record("missing grant guard");Environment.Exit(6);}
                        grant.IsChecked=true;
                        if(!submit.IsEnabled){Record("grant not applied");Environment.Exit(7);}
                        Record("accept once");step=16;
                        submit.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                    }else if(step==16 && subject.Text.Contains("示例丁")){
                        Record("close");step=17;pop.Close();
                    }
                } else if(step==17 && title=="本轮已完成"){
                    Record("confirmed");tm.Stop();win.Close();
                }
            };
            tm.Start();
            return (int)entry.Invoke(null,new object[]{new string[]{"--auto"}});
        } catch(Exception e){Record(e.ToString());return 1;}
    }
}
