// 跟在跑的桥打交道：启动、登录、问状态。只用它现成的 HTTP 接口。
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Web.Script.Serialization;

class Service
{
    public string Url;
    public string StateDir;

    /// <summary>没在跑就拉起来，等就绪（要装依赖、编译时可能几分钟，别在界面线程上调）。</summary>
    public static Service Start(Action<string> progress = null)
    {
        // launch.mjs 输出两行：网址、状态目录。
        string output = Launcher.RunNode("launch.mjs", progress);
        string[] lines = output.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
        if (lines.Length < 2) throw new LaunchException("launch.mjs 输出不完整：\n" + output);
        return new Service { Url = lines[0].Trim(), StateDir = lines[1].Trim() };
    }

    public string Passphrase
    {
        get
        {
            try { return File.ReadAllText(Path.Combine(StateDir, "passphrase.txt")).Trim(); }
            catch (IOException) { return ""; }
        }
    }

    HttpWebRequest Request(string path, int timeoutMs)
    {
        var req = (HttpWebRequest)WebRequest.Create(Url + path);
        req.Proxy = null;
        req.Timeout = timeoutMs;
        return req;
    }

    /// <summary>用本机的口令文件换一个登录 cookie（名=值）；换不到返回 null，让人在页面上自己输。</summary>
    public string[] Login()
    {
        string pass = Passphrase;
        if (pass == "") return null;
        try
        {
            var req = Request("/api/login", 10000);
            req.Method = "POST";
            req.ContentType = "application/json";
            var data = new Dictionary<string, string> { { "passphrase", pass } };
            byte[] body = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(data));
            using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
            using (var res = req.GetResponse())
            {
                string cookie = res.Headers["Set-Cookie"];
                return cookie == null ? null : cookie.Split(';')[0].Split(new[] { '=' }, 2);
            }
        }
        catch (WebException) { return null; }
    }

    /// <summary>会话 id → 这一轮是不是还在跑；连不上返回 null。</summary>
    public Dictionary<string, bool> Turns()
    {
        try
        {
            using (var res = Request("/healthz", 3000).GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
            {
                var turns = new Dictionary<string, bool>();
                var root = new JavaScriptSerializer().DeserializeObject(reader.ReadToEnd()) as Dictionary<string, object>;
                object list;
                if (root == null || !root.TryGetValue("sessions", out list) || !(list is object[])) return turns;
                foreach (object item in (object[])list)
                {
                    var s = item as Dictionary<string, object>;
                    if (s != null && s.ContainsKey("id") && s.ContainsKey("turnActive"))
                        turns[Convert.ToString(s["id"])] = Equals(s["turnActive"], true);
                }
                return turns;
            }
        }
        catch (WebException) { return null; }
        catch (IOException) { return null; }
        catch (ArgumentException) { return null; }
    }
}
