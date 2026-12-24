using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Independent Windows driver for this application. No Codex runtime dependency.
public class WindowsDriver {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern uint GetDoubleClickTime();
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder text, int count);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT rect);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int n);
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X,Y; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder text, int count);
  static bool IsTaskbarClick(Dictionary<string,object> a) {
    if(Convert.ToString(Read(a,"action",""))!="click") return false;
    double x=Convert.ToDouble(Read(a,"x",-1)),y=Convert.ToDouble(Read(a,"y",-1));
    if(double.IsNaN(x)||double.IsNaN(y)||x<0||x>1000||y<0||y>1000)return false;
    var h=GetAncestor(WindowFromPoint(new POINT {X=(int)(x*(GetSystemMetrics(0)-1)/1000),Y=(int)(y*(GetSystemMetrics(1)-1)/1000)}),2);
    var name=new System.Text.StringBuilder(256);GetClassName(h,name,256);
    return ProcessName(h).ToLowerInvariant()=="explorer" && (name.ToString()=="Shell_TrayWnd"||name.ToString()=="Shell_SecondaryTrayWnd");
  }
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left,Top,Right,Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION data; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSE mouse; [FieldOffset(0)] public KEY key; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSE { public int x,y; public uint data, flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEY { public ushort code, scan; public uint flags,time; public UIntPtr extra; }
  static readonly UIntPtr Marker=new UIntPtr(0x54414C4B);
  [StructLayout(LayoutKind.Sequential)] struct GUIINFO {public uint size,flags;public IntPtr active,focus,capture,menu,move,caret;public RECT caretRect;}
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread,ref GUIINFO info);
  static string Focus(){var g=new GUIINFO();g.size=(uint)Marshal.SizeOf(typeof(GUIINFO));return GetGUIThreadInfo(0,ref g)?g.focus.ToInt64().ToString():null;}
  static JavaScriptSerializer json = new JavaScriptSerializer();
  static object Read(Dictionary<string,object> a,string k,object fallback) { return a.ContainsKey(k)?a[k]:fallback; }
  static void Mouse(uint flags, uint data) {
    var input = new INPUT { type=0, data=new UNION { mouse=new MOUSE {flags=flags,data=data,extra=Marker} } };
    if(SendInput(1,new INPUT[]{input},Marshal.SizeOf(typeof(INPUT)))!=1) throw new Exception("Windows refused mouse input");
  }
  static string ProcessName(IntPtr hwnd) {
    uint pid; GetWindowThreadProcessId(hwnd,out pid);
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return "unknown"; }
  }
  static object Observe() {
    var h=GetForegroundWindow(); var title=new System.Text.StringBuilder(2048); GetWindowText(h,title,2048);
    RECT r; GetWindowRect(h,out r);
    return new { window=h.ToInt64().ToString(), process=ProcessName(h), title=title.ToString(),
      width=GetSystemMetrics(0),height=GetSystemMetrics(1),focus=Focus(),bounds=new {left=r.Left,top=r.Top,right=r.Right,bottom=r.Bottom} };
  }
  static void Guard(Dictionary<string,object> a) {
    var h=GetForegroundWindow(); var expected=Convert.ToString(Read(a,"expectedWindow",""));
    string currentProcess=ProcessName(h).ToLowerInvariant();
    if(h==IntPtr.Zero||currentProcess=="lockapp"||currentProcess=="logonui"||currentProcess=="consent"||currentProcess=="credentialuibroker")throw new Exception("Protected system desktop");

    if(h==IntPtr.Zero || expected!=h.ToInt64().ToString()) throw new Exception("Foreground window changed; observe again. Expected="+expected+", actual="+h.ToInt64()+", process="+ProcessName(h));
    string inputAction=Convert.ToString(Read(a,"action",""));
    if((inputAction=="type"||inputAction=="key")&&a.ContainsKey("expectedFocus")&&Convert.ToString(a["expectedFocus"])!=Focus())throw new Exception("Input focus changed; observe again");
    string name=ProcessName(h).ToLowerInvariant();
    if(name=="lockapp"||name=="logonui"||name=="consent"||name=="credentialuibroker"||(Convert.ToString(Read(a,"permissionMode",""))!="test-full"&&(name=="codex"||name=="chatgpt"||name=="windowsterminal"||name=="powershell"||name=="cmd")&&!IsTaskbarClick(a))) throw new Exception("Protected application; switch to the intended work app");
    if(a.ContainsKey("expectedBounds")) {
      var b=(Dictionary<string,object>)a["expectedBounds"];RECT r;GetWindowRect(h,out r);
      if(r.Left!=Convert.ToInt32(b["left"])||r.Top!=Convert.ToInt32(b["top"])||r.Right!=Convert.ToInt32(b["right"])||r.Bottom!=Convert.ToInt32(b["bottom"])) throw new Exception("Window moved or resized; observe again");
    }
  }
  static void Act(Dictionary<string,object> a) {
    Guard(a); string action=Convert.ToString(Read(a,"action",""));
    if(action=="click"||action=="double_click"||action=="right_click") {
      double nx=Convert.ToDouble(Read(a,"x",-1)),ny=Convert.ToDouble(Read(a,"y",-1));
      if(nx<0||nx>1000||ny<0||ny>1000) throw new Exception("Coordinates must be 0..1000");
      var move=new INPUT {type=0,data=new UNION {mouse=new MOUSE {x=(int)(nx*65535/1000),y=(int)(ny*65535/1000),flags=0x8001,extra=Marker}}};
      if(SendInput(1,new INPUT[]{move},Marshal.SizeOf(typeof(INPUT)))!=1)throw new Exception("Windows refused cursor input");
      uint down=action=="right_click"?8u:2u,up=action=="right_click"?16u:4u;
      Mouse(down,0);Mouse(up,0);
      if(action=="double_click") {System.Threading.Thread.Sleep(80);Mouse(down,0);Mouse(up,0);}
    } else if(action=="type") {
      string text=Convert.ToString(Read(a,"text","")); if(text.Length>2000) throw new Exception("Type at most 2000 characters per action");
      foreach(char c in text) {
        Guard(a);
        var down=new INPUT {type=1,data=new UNION {key=new KEY {scan=c,flags=4,extra=Marker}}};
        var up=new INPUT {type=1,data=new UNION {key=new KEY {scan=c,flags=6,extra=Marker}}};
        if(SendInput(2,new INPUT[]{down,up},Marshal.SizeOf(typeof(INPUT)))!=2) throw new Exception("Windows refused keyboard input");
      }
    } else if(action=="key") {
      string text=Convert.ToString(Read(a,"text","")).ToUpperInvariant();
      var aliases=new Dictionary<string,string>{{"CONTROL","CTRL"},{"CONTROL_L","CTRL"},{"RETURN","ENTER"},{"ESCAPE","ESC"}};
      var codes=new Dictionary<string,ushort>{{"CTRL",0x11},{"SHIFT",0x10},{"ALT",0x12},{"WIN",0x5B},{"ENTER",13},{"TAB",9},{"ESC",27},{"BACKSPACE",8},{"DELETE",46},{"UP",38},{"DOWN",40},{"LEFT",37},{"RIGHT",39},{"HOME",36},{"END",35},{"PAGEUP",33},{"PAGEDOWN",34},{"F2",113},{"F5",116}};
      var pressed=new List<ushort>();
      try{foreach(string part in text.Split('+')){string name=aliases.ContainsKey(part)?aliases[part]:part;ushort code;if(codes.ContainsKey(name))code=codes[name];else if(name.Length==1&&char.IsLetterOrDigit(name[0]))code=(ushort)name[0];else throw new Exception("Unsupported key combination");pressed.Add(code);var down=new INPUT {type=1,data=new UNION {key=new KEY {code=code,extra=Marker}}};if(SendInput(1,new INPUT[]{down},Marshal.SizeOf(typeof(INPUT)))!=1)throw new Exception("Windows refused key input");}}
      finally{for(int i=pressed.Count-1;i>=0;i--){var up=new INPUT {type=1,data=new UNION {key=new KEY {code=pressed[i],flags=2,extra=Marker}}};SendInput(1,new INPUT[]{up},Marshal.SizeOf(typeof(INPUT)));}}
    } else if(action=="scroll") {
      int amount=Convert.ToInt32(Read(a,"amount",0)); if(Math.Abs(amount)>1200) throw new Exception("Scroll limit exceeded");
      Mouse(0x800,unchecked((uint)amount));
    } else throw new Exception("Unknown action");
  }
  [STAThread] public static int Main() {
    Console.InputEncoding=new System.Text.UTF8Encoding(false);Console.OutputEncoding=new System.Text.UTF8Encoding(false);
    SetProcessDPIAware();
    try {
      var args=json.Deserialize<Dictionary<string,object>>(Console.ReadLine());
      if(Convert.ToString(Read(args,"action","observe"))=="preferences"){Console.WriteLine(json.Serialize(new {ok=true,observation=new {doubleClickMs=GetDoubleClickTime()}}));return 0;}
      if(Convert.ToString(Read(args,"action","observe"))!="observe") Act(args);
      Console.WriteLine(json.Serialize(new {ok=true,observation=Observe()}));return 0;
    } catch(Exception e) { Console.WriteLine(json.Serialize(new {ok=false,error=e.Message}));return 1; }
  }
}
