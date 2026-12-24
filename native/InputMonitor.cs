using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public class InputMonitor {
 delegate IntPtr Hook(int code,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id,Hook callback,IntPtr module,uint thread);
 [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook,int code,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
 [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
 [StructLayout(LayoutKind.Sequential)] struct Mouse {public int x,y;public uint data,flags,time;public UIntPtr extra;}
 [StructLayout(LayoutKind.Sequential)] struct Key {public uint code,scan,flags,time;public UIntPtr extra;}
 static readonly ulong Marker=0x54414C4B;static Hook mouse=MouseHook,key=KeyHook;
 static IntPtr MouseHook(int c,IntPtr w,IntPtr l){if(c>=0){var v=(Mouse)Marshal.PtrToStructure(l,typeof(Mouse));if(v.extra.ToUInt64()!=Marker)Console.WriteLine("input");}return CallNextHookEx(IntPtr.Zero,c,w,l);}
 static IntPtr KeyHook(int c,IntPtr w,IntPtr l){if(c>=0){var v=(Key)Marshal.PtrToStructure(l,typeof(Key));if(v.extra.ToUInt64()!=Marker)Console.WriteLine("input");}return CallNextHookEx(IntPtr.Zero,c,w,l);}
 [STAThread] public static int Main(string[] args){var m=SetWindowsHookEx(14,mouse,GetModuleHandle(null),0);var k=SetWindowsHookEx(13,key,GetModuleHandle(null),0);if(m==IntPtr.Zero||k==IntPtr.Zero)return 1;Console.WriteLine("ready");System.Diagnostics.Process parent=null;var watch=new Timer {Interval=1000};if(args.Length>0){try{parent=System.Diagnostics.Process.GetProcessById(int.Parse(args[0]));}catch{return 1;}watch.Tick+=(s,e)=>{try{if(parent.HasExited)Application.Exit();}catch{Application.Exit();}};watch.Start();}try{Application.Run();}finally{UnhookWindowsHookEx(m);UnhookWindowsHookEx(k);}return 0;}
}
