// Minimal dependency-free relay + static file server for Seep (compiled by start-server.ps1).
// It serves the game files and relays messages between phones. It never looks at game data.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public class RelayClient
{
    public string Token;
    public BlockingCollection<string> Queue;
    public bool Online;
    public string Last; // last message sent to this client, replayed on reconnect
}

public class RelayRoom
{
    public string Code;
    public string HostToken;
    public Dictionary<string, RelayClient> Clients = new Dictionary<string, RelayClient>();
}

public static class SeepServer
{
    static Dictionary<string, RelayRoom> rooms = new Dictionary<string, RelayRoom>();
    static object L = new object();
    static string root;
    static Regex tokenRe = new Regex("^[A-Za-z0-9]{6,40}$");
    static Regex codeRe = new Regex("^[A-Z]{4}$");
    static Regex fileRe = new Regex("^/([A-Za-z0-9_\\-]+\\.(html|js|css))$");

    public static void Run(int port, string rootDir)
    {
        root = rootDir;
        TcpListener listener = new TcpListener(IPAddress.Any, port);
        listener.Start();
        while (true)
        {
            TcpClient c = listener.AcceptTcpClient();
            Thread t = new Thread(delegate () { Handle(c); });
            t.IsBackground = true;
            t.Start();
        }
    }

    public static string[] LanAddresses()
    {
        List<string> list = new List<string>();
        foreach (IPAddress a in Dns.GetHostAddresses(Dns.GetHostName()))
            if (a.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(a) && !a.ToString().StartsWith("169.254"))
                list.Add(a.ToString());
        return list.ToArray();
    }

    static void Handle(TcpClient c)
    {
        try
        {
            c.NoDelay = true;
            c.ReceiveTimeout = 15000;
            NetworkStream s = c.GetStream();
            string head = ReadHead(s);
            if (head == null) { c.Close(); return; }
            string[] lines = head.Split(new string[] { "\r\n" }, StringSplitOptions.None);
            string[] rl = lines[0].Split(' ');
            if (rl.Length < 2) { c.Close(); return; }
            string method = rl[0];
            string target = rl[1];
            int contentLength = 0;
            for (int i = 1; i < lines.Length; i++)
            {
                if (lines[i].StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                    int.TryParse(lines[i].Substring(15).Trim(), out contentLength);
            }
            string body = "";
            if (contentLength > 0)
            {
                if (contentLength > 200000) { Respond(s, 413, "text/plain", "too large"); c.Close(); return; }
                byte[] buf = new byte[contentLength];
                int got = 0;
                while (got < contentLength)
                {
                    int n = s.Read(buf, got, contentLength - got);
                    if (n <= 0) break;
                    got += n;
                }
                body = Encoding.UTF8.GetString(buf, 0, got);
            }
            string path = target;
            string query = "";
            int q = target.IndexOf('?');
            if (q >= 0) { path = target.Substring(0, q); query = target.Substring(q + 1); }
            Dictionary<string, string> qs = ParseQuery(query);

            if (path == "/api/room") { Respond(s, CreateRoom(qs), "text/plain", ""); }
            else if (path == "/api/check") { Check(s, qs); }
            else if (path == "/api/info") { Info(s); }
            else if (path == "/api/send" && method == "POST") { Send(s, qs, body); }
            else if (path == "/api/events") { Events(c, s, qs); return; }
            else { Static(s, path); }
            c.Close();
        }
        catch (Exception)
        {
            try { c.Close(); } catch (Exception) { }
        }
    }

    static string ReadHead(NetworkStream s)
    {
        MemoryStream ms = new MemoryStream();
        byte[] one = new byte[1];
        while (ms.Length < 65536)
        {
            int n = s.Read(one, 0, 1);
            if (n <= 0) return null;
            ms.WriteByte(one[0]);
            if (ms.Length >= 4)
            {
                byte[] b = ms.GetBuffer();
                long l = ms.Length;
                if (b[l - 4] == 13 && b[l - 3] == 10 && b[l - 2] == 13 && b[l - 1] == 10)
                    return Encoding.ASCII.GetString(b, 0, (int)l - 4);
            }
        }
        return null;
    }

    static Dictionary<string, string> ParseQuery(string q)
    {
        Dictionary<string, string> d = new Dictionary<string, string>();
        foreach (string part in q.Split('&'))
        {
            if (part.Length == 0) continue;
            int i = part.IndexOf('=');
            string k = i < 0 ? part : part.Substring(0, i);
            string v = i < 0 ? "" : Uri.UnescapeDataString(part.Substring(i + 1));
            d[k] = v;
        }
        return d;
    }

    static string Get(Dictionary<string, string> qs, string k)
    {
        string v;
        return qs.TryGetValue(k, out v) ? v : "";
    }

    static void Respond(Stream s, int code, string ctype, string text)
    {
        Respond(s, code, ctype, Encoding.UTF8.GetBytes(text));
    }

    static void Respond(Stream s, int code, string ctype, byte[] body)
    {
        string status = code == 200 ? "OK" : (code == 404 ? "Not Found" : (code == 409 ? "Conflict" : "Error"));
        string h = "HTTP/1.1 " + code + " " + status + "\r\nContent-Type: " + ctype + "; charset=utf-8\r\nContent-Length: " +
                   body.Length + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
        byte[] hb = Encoding.ASCII.GetBytes(h);
        s.Write(hb, 0, hb.Length);
        s.Write(body, 0, body.Length);
        s.Flush();
    }

    // Respond overload taking a code from CreateRoom (returns status text)
    static void Respond(Stream s, string result, string ctype, string text)
    {
        Respond(s, result == "ok" ? 200 : (result == "conflict" ? 409 : 400), ctype, result);
    }

    static string CreateRoom(Dictionary<string, string> qs)
    {
        string code = Get(qs, "code");
        string token = Get(qs, "token");
        if (!codeRe.IsMatch(code) || !tokenRe.IsMatch(token)) return "bad";
        lock (L)
        {
            RelayRoom r;
            if (rooms.TryGetValue(code, out r))
                return r.HostToken == token ? "ok" : "conflict";
            r = new RelayRoom();
            r.Code = code;
            r.HostToken = token;
            rooms[code] = r;
            return "ok";
        }
    }

    static void Check(Stream s, Dictionary<string, string> qs)
    {
        bool exists;
        lock (L) { exists = rooms.ContainsKey(Get(qs, "room")); }
        Respond(s, exists ? 200 : 404, "text/plain", exists ? "ok" : "no such room");
    }

    static void Info(Stream s)
    {
        string[] ips = LanAddresses();
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < ips.Length; i++) { if (i > 0) sb.Append(","); sb.Append("\"" + ips[i] + "\""); }
        sb.Append("]");
        Respond(s, 200, "application/json", sb.ToString());
    }

    static void Static(Stream s, string path)
    {
        if (path == "/") path = "/index.html";
        Match m = fileRe.Match(path);
        if (!m.Success) { Respond(s, 404, "text/plain", "not found"); return; }
        string file = Path.Combine(root, m.Groups[1].Value);
        if (!File.Exists(file)) { Respond(s, 404, "text/plain", "not found"); return; }
        string ext = m.Groups[2].Value;
        string ct = ext == "html" ? "text/html" : (ext == "js" ? "application/javascript" : "text/css");
        Respond(s, 200, ct, File.ReadAllBytes(file));
    }

    static void Deliver(RelayClient c, string msg, bool store)
    {
        if (store) c.Last = msg;
        if (c.Online && c.Queue != null) c.Queue.Add(msg);
    }

    static void Send(Stream s, Dictionary<string, string> qs, string body)
    {
        string room = Get(qs, "room"), token = Get(qs, "token"), to = Get(qs, "to");
        if (!body.StartsWith("{")) { Respond(s, 400, "text/plain", "bad body"); return; }
        lock (L)
        {
            RelayRoom r;
            RelayClient me;
            if (!rooms.TryGetValue(room, out r) || !r.Clients.TryGetValue(token, out me)) { Respond(s, 404, "text/plain", "unknown"); return; }
            if (token == r.HostToken)
            {
                foreach (RelayClient c in r.Clients.Values)
                {
                    if (c.Token == r.HostToken) continue;
                    if (to == "*" || to == c.Token) Deliver(c, body, true);
                }
            }
            else
            {
                RelayClient host;
                if (r.Clients.TryGetValue(r.HostToken, out host))
                    Deliver(host, "{\"type\":\"from\",\"token\":\"" + token + "\",\"msg\":" + body + "}", false);
            }
        }
        Respond(s, 200, "text/plain", "ok");
    }

    static void Presence(RelayRoom r, string token, bool online)
    {
        // caller holds the lock
        RelayClient host;
        if (token != r.HostToken && r.Clients.TryGetValue(r.HostToken, out host))
            Deliver(host, "{\"type\":\"presence\",\"token\":\"" + token + "\",\"online\":" + (online ? "true" : "false") + "}", false);
        if (token == r.HostToken)
            foreach (RelayClient c in r.Clients.Values)
                if (c.Token != token) Deliver(c, "{\"type\":\"host-status\",\"online\":" + (online ? "true" : "false") + "}", false);
    }

    static void Events(TcpClient tc, NetworkStream s, Dictionary<string, string> qs)
    {
        string room = Get(qs, "room"), token = Get(qs, "token");
        BlockingCollection<string> q = new BlockingCollection<string>();
        RelayRoom r;
        RelayClient me;
        lock (L)
        {
            if (!tokenRe.IsMatch(token) || !rooms.TryGetValue(room, out r))
            {
                Respond(s, 404, "text/plain", "no such room");
                tc.Close();
                return;
            }
            if (!r.Clients.TryGetValue(token, out me))
            {
                me = new RelayClient();
                me.Token = token;
                r.Clients[token] = me;
            }
            if (me.Queue != null) me.Queue.Add(null); // close previous stream for this token
            me.Queue = q;
            me.Online = true;
            RelayClient hostClient;
            bool hostOnline = r.Clients.TryGetValue(r.HostToken, out hostClient) && hostClient.Online;
            if (token != r.HostToken) q.Add("{\"type\":\"host-status\",\"online\":" + (hostOnline ? "true" : "false") + "}");
            if (me.Last != null) q.Add(me.Last);
            Presence(r, token, true);
        }
        try
        {
            tc.ReceiveTimeout = 0;
            byte[] hb = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n: connected\r\n\r\n");
            s.Write(hb, 0, hb.Length);
            s.Flush();
            while (true)
            {
                string item;
                byte[] data;
                if (q.TryTake(out item, 15000))
                {
                    if (item == null) break;
                    data = Encoding.UTF8.GetBytes("data: " + item + "\r\n\r\n");
                }
                else data = Encoding.ASCII.GetBytes(": ping\r\n\r\n");
                s.Write(data, 0, data.Length);
                s.Flush();
            }
        }
        catch (Exception) { }
        finally
        {
            lock (L)
            {
                RelayRoom rr;
                RelayClient cc;
                if (rooms.TryGetValue(room, out rr) && rr.Clients.TryGetValue(token, out cc) && cc.Queue == q)
                {
                    cc.Online = false;
                    cc.Queue = null;
                    Presence(rr, token, false);
                }
            }
            try { tc.Close(); } catch (Exception) { }
        }
    }
}
