using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Collections.Generic;
public class WindowProbe {
 [StructLayout(LayoutKind.Sequential)] struct RECT {public int Left,Top,Right,Bottom;}
 [StructLayout(LayoutKind.Sequential)] struct POINT {public int X,Y;}
 [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,UIntPtr w,IntPtr l,uint flags,uint timeout,out UIntPtr result);
 [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
 [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
 [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
 public static void Main(){var json=new JavaScriptSerializer();string line;while((line=Console.ReadLine())!=null){
  if(line.Length>1024)continue;try{var v=json.Deserialize<Dictionary<string,object>>(line);var id=Convert.ToString(v["id"]);long raw=Int64.Parse(Convert.ToString(v["handle"]));var h=new IntPtr(raw);uint pid;GetWindowThreadProcessId(h,out pid);
   if(!IsWindow(h)||pid!=Convert.ToUInt32(v["pid"])){Console.WriteLine(json.Serialize(new {id,valid=false}));continue;}
   UIntPtr result;var watch=Stopwatch.StartNew();bool responsive=SendMessageTimeout(h,0,UIntPtr.Zero,IntPtr.Zero,3,100,out result)!=IntPtr.Zero;
   RECT r;GetWindowRect(h,out r);POINT p;GetCursorPos(out p);bool down=(GetAsyncKeyState(1)&0x8000)!=0;bool inside=p.X>=r.Left&&p.X<r.Right&&p.Y>=r.Top&&p.Y<r.Bottom;double scale=1;try{scale=Math.Max(1,GetDpiForWindow(h)/96.0);}catch(EntryPointNotFoundException){}
   Console.WriteLine(json.Serialize(new {id,valid=true,responsive,visible=IsWindowVisible(h),elapsedMs=watch.ElapsedMilliseconds,x=r.Left,y=r.Top,width=r.Right-r.Left,height=r.Bottom-r.Top,leftDown=down&&inside,mouseX=down&&inside?(p.X-r.Left)/scale:-1,mouseY=down&&inside?(p.Y-r.Top)/scale:-1}));
  }catch{Console.WriteLine("{\"valid\":false}");}
 }}
}
