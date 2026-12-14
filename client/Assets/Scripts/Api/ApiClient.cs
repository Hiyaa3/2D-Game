using System;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using UnityEngine;
using UnityEngine.Networking;

namespace IdleGame.Api
{
    public class ApiException : Exception
    {
        public readonly long Status;
        public readonly string Code;

        public ApiException(long status, string code, string message) : base(message)
        {
            Status = status;
            Code = code;
        }
    }

    public class ApiClient
    {
        const string DeviceIdKey = "deviceId";
        const string TokenKey = "token";

        readonly string baseUrl;
        string token;

        public ApiClient(string baseUrl)
        {
            this.baseUrl = baseUrl.TrimEnd('/');
            token = PlayerPrefs.GetString(TokenKey, null);
        }

        public static string DeviceId
        {
            get
            {
                var id = PlayerPrefs.GetString(DeviceIdKey, "");
                if (id.Length == 0)
                {
                    id = Guid.NewGuid().ToString();
                    PlayerPrefs.SetString(DeviceIdKey, id);
                    PlayerPrefs.Save();
                }
                // Server accepts only A-Z a-z 0-9 - _
                return new string(id.Where(c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_').ToArray());
            }
        }

        public async Task<AuthResponse> Login()
        {
            var res = await Send<AuthResponse>("POST", "/auth/guest", new { deviceId = DeviceId }, false);
            token = res.token;
            PlayerPrefs.SetString(TokenKey, token);
            PlayerPrefs.Save();
            return res;
        }

        public Task<GameState> GetState() => Authed<GameState>("GET", "/state");
        public Task<CollectResponse> Collect() => Authed<CollectResponse>("POST", "/collect");
        public Task<BuyResponse> Buy(string key) => Authed<BuyResponse>("POST", "/upgrades/buy", new { key });
        public Task<FightResponse> FightBoss() => Authed<FightResponse>("POST", "/combat/boss");
        public Task<StateResponse> Equip(string itemId) => Authed<StateResponse>("POST", "/items/equip", new { itemId });
        public Task<StateResponse> Unequip(string itemId) => Authed<StateResponse>("POST", "/items/unequip", new { itemId });
        public Task<StateResponse> UpgradeItem(string itemId) => Authed<StateResponse>("POST", "/items/upgrade", new { itemId });
        public Task<StateResponse> SellItem(string itemId) => Authed<StateResponse>("POST", "/items/sell", new { itemId });

        public Task<RaidStartResponse> StartRaid() => Authed<RaidStartResponse>("POST", "/raids/start");
        public Task<RaidFinishResponse> FinishRaid(string raidId, RaidFinishBody body) =>
            Authed<RaidFinishResponse>("POST", "/raids/" + UnityWebRequest.EscapeURL(raidId) + "/finish", body);

        async Task<T> Authed<T>(string method, string path, object body = null)
        {
            if (string.IsNullOrEmpty(token)) await Login();
            try
            {
                return await Send<T>(method, path, body, true);
            }
            catch (ApiException e) when (e.Status == 401)
            {
                await Login();
                return await Send<T>(method, path, body, true);
            }
        }

        async Task<T> Send<T>(string method, string path, object body, bool auth)
        {
            using var req = new UnityWebRequest(baseUrl + path, method);
            req.downloadHandler = new DownloadHandlerBuffer();
            if (method != "GET")
            {
                // Always send JSON: UnityWebRequest's default form content type gets a 415 from the server.
                req.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(body ?? new { })));
                req.SetRequestHeader("Content-Type", "application/json");
            }
            if (auth) req.SetRequestHeader("Authorization", "Bearer " + token);
            req.timeout = 15;

            await req.SendWebRequest();

            var text = req.downloadHandler.text;
            if (req.result == UnityWebRequest.Result.Success)
                return JsonConvert.DeserializeObject<T>(text);

            if (req.result != UnityWebRequest.Result.ProtocolError)
                throw new ApiException(0, "NETWORK", "Can't reach the server: " + req.error);

            ErrorBody err = null;
            try { err = JsonConvert.DeserializeObject<ErrorEnvelope>(text)?.error; } catch (JsonException) { }
            throw new ApiException(req.responseCode, err?.code ?? "HTTP_" + req.responseCode, err?.message ?? req.error);
        }
    }
}
