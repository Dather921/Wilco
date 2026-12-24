using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Automation.Text;

public class WindowsInspect {
  static bool dispatchStarted=false;
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,System.Text.StringBuilder s,int count);
  delegate bool EnumProc(IntPtr h,IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc fn,IntPtr p);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,System.Text.StringBuilder text,int count);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h,int msg,out int start,out int end);
  static JavaScriptSerializer json=new JavaScriptSerializer {MaxJsonLength=2000000};
  static object Read(Dictionary<string,object> a,string k,object fallback){return a.ContainsKey(k)?a[k]:fallback;}
  static string Name(IntPtr h){uint pid;GetWindowThreadProcessId(h,out pid);try{return Process.GetProcessById((int)pid).ProcessName;}catch{return "unknown";}}
  static void Check(IntPtr h,Dictionary<string,object> a){
    if(!IsWindow(h))throw new Exception("Target window disappeared; inspect again");
    string p=Name(h).ToLowerInvariant();
    if(p=="lockapp"||p=="logonui"||p=="consent"||p=="credentialuibroker")throw new Exception("Protected system window");
    if(Convert.ToString(Read(a,"permissionMode","interactive"))!="test-full"&&(p=="codex"||p=="chatgpt"||p=="powershell"||p=="cmd"||p=="windowsterminal"))throw new Exception("Protected application");
    uint pid;GetWindowThreadProcessId(h,out pid);if(a.ContainsKey("expectedPid")&&Convert.ToInt64(a["expectedPid"])!=pid)throw new Exception("Target process changed; inspect again");
  }
  static string Id(AutomationElement e){if(e==null)throw new InvalidOperationException("UIA element unavailable");var id=e.GetRuntimeId();if(id==null||id.Length==0)throw new InvalidOperationException("UIA runtime identity unavailable");return string.Join(".",Array.ConvertAll(id,x=>x.ToString()));}
  static bool ProviderFailure(Exception e){return e is ElementNotAvailableException||e is InvalidOperationException||e is COMException||e is NullReferenceException||e is ArgumentException;}
  static string Clip(string s){return (s??"").Length>2000?s.Substring(0,2000):s??"";}
  static bool BackgroundValue(AutomationElement e){
    // Narrow initial support: standard native Edit providers, not arbitrary web/Electron controls.
    if(e.Current.NativeWindowHandle==0)return false;var name=new System.Text.StringBuilder(256);GetClassName(new IntPtr(e.Current.NativeWindowHandle),name,256);
    return name.ToString().Equals("Edit",StringComparison.OrdinalIgnoreCase)||name.ToString().StartsWith("WindowsForms10.EDIT",StringComparison.OrdinalIgnoreCase);
  }
  static bool? Supports(AutomationElement e,AutomationPattern pattern){try{object v;return e.TryGetCurrentPattern(pattern,out v)&&v!=null;}catch(Exception ex){if(!ProviderFailure(ex))throw;return null;}}
  static object Snapshot(AutomationElement e){
    var c=e.Current;object value;string text=null;bool? writable=false;
    try{if(!c.IsPassword&&e.TryGetCurrentPattern(ValuePattern.Pattern,out value)&&value is ValuePattern){var v=((ValuePattern)value).Current;text=Clip(v.Value);writable=!v.IsReadOnly;}}catch(Exception ex){if(!ProviderFailure(ex))throw;writable=null;}
    bool? invoke=Supports(e,InvokePattern.Pattern),select=Supports(e,SelectionItemPattern.Pattern),toggle=Supports(e,TogglePattern.Pattern),expand=Supports(e,ExpandCollapsePattern.Pattern);
    var actions=new List<string>();if(c.IsEnabled&&!c.IsOffscreen&&!c.IsPassword){if(c.IsKeyboardFocusable)actions.Add("control_focus");if(invoke==true)actions.Add("control_invoke");if(select==true)actions.Add("control_select");if(toggle==true)actions.Add("control_toggle");if(expand==true){actions.Add("control_expand");actions.Add("control_collapse");}if(writable==true)actions.Add("control_set_value");}
    object parentInfo=null;try{var parent=TreeWalker.ControlViewWalker.GetParent(e);for(int depth=0;parent!=null&&depth<4;depth++,parent=TreeWalker.ControlViewWalker.GetParent(parent)){if(!string.IsNullOrWhiteSpace(parent.Current.Name)){parentInfo=new {id=Id(parent),name=Clip(parent.Current.Name),type=parent.Current.ControlType.ProgrammaticName};break;}}}catch(Exception ex){if(!ProviderFailure(ex))throw;}
    string toggleState=null;bool? selected=null;try{if(toggle==true&&e.TryGetCurrentPattern(TogglePattern.Pattern,out value))toggleState=((TogglePattern)value).Current.ToggleState.ToString();if(select==true&&e.TryGetCurrentPattern(SelectionItemPattern.Pattern,out value))selected=((SelectionItemPattern)value).Current.IsSelected;}catch(Exception ex){if(!ProviderFailure(ex))throw;}
    var r=c.BoundingRectangle;return new {parent=parentInfo,toggleState=toggleState,selected=selected,id=Id(e),name=Clip(c.Name),automationId=c.AutomationId,type=c.ControlType==null?"Unknown":c.ControlType.ProgrammaticName,enabled=c.IsEnabled,offscreen=c.IsOffscreen,focused=c.HasKeyboardFocus,password=c.IsPassword,value=text,writable=writable,invoke=invoke,
      capabilities=new {invoke=invoke,select=select,toggle=toggle,expandCollapse=expand,focus=c.IsKeyboardFocusable,setValue=writable},backgroundActions=writable==true&&BackgroundValue(e)?new string[]{"control_set_value"}:new string[0],allowedActions=actions,bounds=r.IsEmpty?null:new {left=r.Left,top=r.Top,width=r.Width,height=r.Height},fallback="If required capability is false use another allowed action or obtain a fresh screen observation; null means unknown, not supported=true"};
  }
  static List<AutomationElement> Elements(AutomationElement root,out bool truncated,out int errors){
    bool capped=false;var result=new List<AutomationElement>();var queue=new Queue<AutomationElement>();queue.Enqueue(root);var walker=TreeWalker.ControlViewWalker;
    errors=0;
    while(queue.Count>0&&result.Count<300){var item=queue.Dequeue();if(item==null){errors++;continue;}result.Add(item);try{var child=walker.GetFirstChild(item);while(child!=null&&queue.Count+result.Count<301){queue.Enqueue(child);child=walker.GetNextSibling(child);}if(child!=null)capped=true;}catch(Exception e){if(!ProviderFailure(e))throw;errors++;}}
    truncated=capped||queue.Count>0;return result;
  }
  static Dictionary<string,object> EditorBinding(Dictionary<string,object> a){
    var h=GetForegroundWindow();Check(h,a);
    var e=AutomationElement.FocusedElement;if(e==null||e.Current.IsPassword||!e.Current.IsEnabled)throw new Exception("No writable focused text field");
    object pattern;if(!e.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))throw new Exception("Text field has no verifiable ValuePattern; copy manually");
    var value=((ValuePattern)pattern);if(value.Current.IsReadOnly)throw new Exception("Text field is read-only");
    string text=value.Current.Value;if(text.Length>100000)throw new Exception("Existing text too long to bind safely");
    int start=-1,end=-1;
    if(e.TryGetCurrentPattern(TextPattern.Pattern,out pattern)){
      var tp=(TextPattern)pattern;var selected=tp.GetSelection();
      if(selected!=null&&selected.Length==1){
        var prefix=tp.DocumentRange.Clone();prefix.MoveEndpointByRange(TextPatternRangeEndpoint.End,selected[0],TextPatternRangeEndpoint.Start);
        start=prefix.GetText(100001).Length;string selection=selected[0].GetText(100001);end=start+selection.Length;
        if(end>text.Length||start<0||text.Substring(start,end-start)!=selection){start=-1;end=-1;}
      }
    }
    if(start<0&&e.Current.NativeWindowHandle!=0){
      var cls=new System.Text.StringBuilder(256);GetClassName(new IntPtr(e.Current.NativeWindowHandle),cls,256);
      if(cls.ToString().IndexOf("EDIT",StringComparison.OrdinalIgnoreCase)>=0)SendMessage(new IntPtr(e.Current.NativeWindowHandle),0xB0,out start,out end);
    }
    if(start<0||end<start||end>text.Length)throw new Exception("Cannot verify insertion point; copy manually");
    // Replacement of user-owned selected text is outside L1; keep it untouched.
    if(start!=end)throw new Exception("Please place a caret without selecting existing text");
    uint pid;GetWindowThreadProcessId(h,out pid);
    var caption=new System.Text.StringBuilder(2048);GetWindowText(h,caption,2048);
    return new Dictionary<string,object>{{"window",h.ToInt64().ToString()},{"pid",(long)pid},{"id",Id(e)},{"value",text},{"start",start},{"end",end},{"title",caption.ToString()}};
  }
  static object Run(Dictionary<string,object> a){
    string action=Convert.ToString(Read(a,"action","windows"));
    if(action=="editor_bind")return EditorBinding(a);
    if(action=="editor_insert"){
      var expected=Read(a,"binding",null) as Dictionary<string,object>;if(expected==null)throw new Exception("Binding missing");
      var now=EditorBinding(a);
      foreach(string key in new[]{"window","pid","id","value","start","end"})if(Convert.ToString(now[key])!=Convert.ToString(Read(expected,key,"")))throw new Exception("Text target, content, focus or caret changed; no input sent");
      string inserted=Convert.ToString(Read(a,"text",""));if(inserted.Length==0||inserted.Length>50000)throw new Exception("Invalid manuscript size");
      var editorElement=AutomationElement.FocusedElement;object editorPattern;if(!editorElement.TryGetCurrentPattern(ValuePattern.Pattern,out editorPattern))throw new Exception("Target no longer writable");
      var editorValue=(ValuePattern)editorPattern;string old=Convert.ToString(now["value"]);int at=Convert.ToInt32(now["start"]);
      string updated=old.Substring(0,at)+inserted+old.Substring(at);
      if(Id(editorElement)!=Convert.ToString(now["id"])||GetForegroundWindow().ToInt64().ToString()!=Convert.ToString(now["window"])||editorValue.Current.Value!=old)throw new Exception("Target changed before insertion; no input sent");
      dispatchStarted=true;editorValue.SetValue(updated);
      return new {inserted=editorValue.Current.Value==updated,verified=editorValue.Current.Value==updated,dispatchStatus=editorValue.Current.Value==updated?"returned":"unknown",note="Only inserted text; no Enter or send action"};
    }
    if(action=="windows"){
      var windows=new List<object>();EnumWindows((h,p)=>{if(windows.Count>=100)return false;if(!IsWindowVisible(h))return true;var title=new System.Text.StringBuilder(2048);GetWindowText(h,title,2048);if(title.Length==0)return true;uint pid;GetWindowThreadProcessId(h,out pid);windows.Add(new {window=h.ToInt64().ToString(),pid=pid,process=Name(h),title=title.ToString(),foreground=h==GetForegroundWindow()});return true;},IntPtr.Zero);
      return new {windows=windows,platform=Environment.OSVersion.VersionString,architecture=Environment.Is64BitOperatingSystem?"x64":"x86",observedAt=DateTime.UtcNow.ToString("o")};
    }
    if(action=="focus_info"){
      var focused=AutomationElement.FocusedElement;if(focused==null)return new {known=false};
      object focusPattern;string selection=null;
      if(!focused.Current.IsPassword&&focused.TryGetCurrentPattern(TextPattern.Pattern,out focusPattern)&&focusPattern is TextPattern){
        var tp=(TextPattern)focusPattern;var ranges=tp.GetSelection();var texts=new List<string>();foreach(var range in ranges??new TextPatternRange[0]){if(range==null||tp.DocumentRange==null)continue;var prefix=tp.DocumentRange.Clone();prefix.MoveEndpointByRange(TextPatternRangeEndpoint.End,range,TextPatternRangeEndpoint.Start);texts.Add(prefix.GetText(10001).Length+":"+range.GetText(10001));};
        using(var sha=System.Security.Cryptography.SHA256.Create())selection=Convert.ToBase64String(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(string.Join("\u001f",texts.ToArray()))));
      }
      if(selection==null&&!focused.Current.IsPassword&&focused.Current.NativeWindowHandle!=0){var cls=new System.Text.StringBuilder(256);var edit=new IntPtr(focused.Current.NativeWindowHandle);GetClassName(edit,cls,256);if(cls.ToString().IndexOf("EDIT",StringComparison.OrdinalIgnoreCase)>=0){int start,end;SendMessage(edit,0xB0,out start,out end);selection=start+":"+end;}}
      return new {known=true,selectionKnown=selection!=null,id=Id(focused),pid=focused.Current.ProcessId,password=focused.Current.IsPassword,selectionHash=selection};
    }
    var handle=new IntPtr(Convert.ToInt64(Read(a,"window","0")));Check(handle,a);
    if(action=="focus_window"){
      dispatchStarted=true;if(IsIconic(handle))ShowWindow(handle,9);SetForegroundWindow(handle);System.Threading.Thread.Sleep(150);
      if(GetForegroundWindow()!=handle){try{AutomationElement.FromHandle(handle).SetFocus();System.Threading.Thread.Sleep(150);}catch{}}
      if(GetForegroundWindow()!=handle)throw new Exception("Windows refused focus; no input sent (actual="+GetForegroundWindow().ToInt64()+", expected="+handle.ToInt64()+")");
      return new {focused=true,window=handle.ToInt64().ToString()};
    }
    AutomationElement root=null;bool truncated=false;int providerErrors=0;var items=new List<AutomationElement>();
    try{root=AutomationElement.FromHandle(handle);items=Elements(root,out truncated,out providerErrors);}catch(Exception e){if(!ProviderFailure(e))throw;providerErrors++;}
    if(action=="controls"){var views=new List<object>();foreach(var item in items){try{views.Add(Snapshot(item));}catch(Exception e){if(!ProviderFailure(e))throw;providerErrors++;}}uint pid;GetWindowThreadProcessId(handle,out pid);var caption=new System.Text.StringBuilder(2048);GetWindowText(handle,caption,2048);return new {title=caption.ToString(),process=Name(handle),window=handle.ToInt64().ToString(),pid=pid,foreground=handle==GetForegroundWindow(),controls=views,truncated=truncated,status=views.Count==0?"unavailable":providerErrors>0||truncated?"partial":"ready",providerErrors=providerErrors,note=providerErrors>0||views.Count==0?"UIA provider incomplete or unavailable; use a fresh visual observation for unsupported controls":null};}
    bool background=Convert.ToBoolean(Read(a,"background",false));
    if(!background&&GetForegroundWindow()!=handle)throw new Exception("Target window is not foreground; focus it and inspect again");
    string id=Convert.ToString(Read(a,"controlId",""));AutomationElement target=null;foreach(var item in items){try{if(Id(item)==id){target=item;break;}}catch(Exception e){if(!ProviderFailure(e))throw;}}
    if(target==null)throw new Exception("Control disappeared; inspect again");
    if(background&&(action!="set_value"||!BackgroundValue(target)||GetForegroundWindow()==handle))throw new Exception("Background action unsupported or target now used in foreground; inspect again");
    if(target.Current.IsPassword||!target.Current.IsEnabled||target.Current.IsOffscreen)throw new Exception("Control is password, disabled or offscreen");
    Check(handle,a);
    if(action=="focus"){dispatchStarted=true;target.SetFocus();return new {focused=target.Current.HasKeyboardFocus,control=Snapshot(target)};}
    object pattern;
    if(action=="set_value"){
      if(!target.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)||!(pattern is ValuePattern))throw new Exception("ValuePattern unavailable; use visual fallback");
      var v=(ValuePattern)pattern;if(v.Current.IsReadOnly)throw new Exception("Control is read-only");
      if(!a.ContainsKey("expectedValue")||v.Current.Value!=Convert.ToString(a["expectedValue"]))throw new Exception("Control text changed; inspect again");
      string text=Convert.ToString(Read(a,"text",""));if(text.Length>10000)throw new Exception("Text too long");
      dispatchStarted=true;v.SetValue(text);if(background&&GetForegroundWindow()==handle)throw new Exception("Foreground changed to target during background operation; verify before retry");return new {valueVerified=v.Current.Value==text,delivery=background?"background":"foreground",control=Snapshot(target)};
    }
    if(action=="invoke"){
      if(!target.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)||!(pattern is InvokePattern))throw new Exception("InvokePattern unavailable; use visual fallback");
      dispatchStarted=true;((InvokePattern)pattern).Invoke();return new {actionIssued=true,note="Invocation is not outcome verification; inspect the result"};
    }
    if(action=="select"){
      if(!target.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern)||!(pattern is SelectionItemPattern))throw new Exception("SelectionItemPattern unavailable; use another allowed action");
      dispatchStarted=true;((SelectionItemPattern)pattern).Select();return new {selectionVerified=((SelectionItemPattern)pattern).Current.IsSelected,control=Snapshot(target)};
    }
    if(action=="toggle"){
      if(!target.TryGetCurrentPattern(TogglePattern.Pattern,out pattern)||!(pattern is TogglePattern))throw new Exception("TogglePattern unavailable");
      var togglePattern=(TogglePattern)pattern;string expected=Convert.ToString(Read(a,"desiredState",""));if(expected!=""&&expected!="On"&&expected!="Off")throw new Exception("desiredState must be On or Off");if(expected!=""&&togglePattern.Current.ToggleState==ToggleState.Indeterminate)throw new Exception("Toggle state unknown; inspect again");if(expected==""||togglePattern.Current.ToggleState.ToString()!=expected){dispatchStarted=true;togglePattern.Toggle();}return new {toggleState=((TogglePattern)pattern).Current.ToggleState.ToString(),control=Snapshot(target)};
    }
    if(action=="expand"||action=="collapse"){
      if(!target.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out pattern)||!(pattern is ExpandCollapsePattern))throw new Exception("ExpandCollapsePattern unavailable");
      dispatchStarted=true;if(action=="expand")((ExpandCollapsePattern)pattern).Expand();else ((ExpandCollapsePattern)pattern).Collapse();return new {expandState=((ExpandCollapsePattern)pattern).Current.ExpandCollapseState.ToString(),control=Snapshot(target)};
    }
    throw new Exception("Unknown structured action");
  }
  [STAThread] public static int Main(){Console.InputEncoding=new System.Text.UTF8Encoding(false);Console.OutputEncoding=new System.Text.UTF8Encoding(false);SetProcessDPIAware();try{Console.WriteLine(json.Serialize(new {ok=true,observation=Run(json.Deserialize<Dictionary<string,object>>(Console.ReadLine()))}));return 0;}catch(Exception e){Console.WriteLine(json.Serialize(new {ok=false,error=e.Message,dispatchStatus=dispatchStarted?"unknown":"not_dispatched"}));return 1;}}
}
