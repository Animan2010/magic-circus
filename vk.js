// Мост между игрой (GWT, WebPlatform.java) и VK Bridge (vk-bridge.js, @vkontakte/vk-bridge 2.15.12).
//
// Интерфейс тот же, что у мостов Яндекса и Playgama (window.MagicCircusPlatform). Сохранения,
// как и в прежней ВК-версии, - localStorage браузера (Gdx Preferences "MAGIC_CIRCUS"): прогресс
// старых игроков подхватится, если игра открывается с того же адреса, что и раньше. Сверху -
// облачная копия прогресса в хранилище ВК (VKWebAppStorage) в формате Playgama: на другом
// устройстве или после очистки браузера игра восстановит пройденные уровни.
// Если VK Bridge не загрузился (локальный запуск), игра работает без него.
(function () {
    "use strict";

    // Сколько ждать VKWebAppInit, прежде чем запускать игру без ВК
    var SDK_TIMEOUT_MS = 5000;
    // Межстраничная реклама - не раньше, чем через 45 секунд после запуска (требование ВК)
    var INTERSTITIAL_START_DELAY_MS = 45000;
    // И не чаще раза в минуту - как в прежней ВК-версии (сам ВК частоту не ограничивает)
    var INTERSTITIAL_INTERVAL_MS = 60000;
    var lastInterstitialTime = 0;

    // Ключи облачного прогресса: предметы 0-4 и пройденные уровни паков 0-2 (как у Playgama)
    var PROGRESS_KEYS = ["item_1", "item_2", "item_3", "item_4", "item_5",
        "levels_1", "levels_2", "levels_3"];

    var startTime = Date.now();
    var vk = null;
    var ready = false;
    var language = detectLanguage();
    var adOpen = false;     // идет полноэкранная реклама
    var viewHidden = false; // ВК свернул приложение (VKWebAppViewHide)
    var bannerShown = false;
    var listener = null;

    function log(message) {
        console.log("[VK] " + message);
    }

    // Аудитория ВК русскоязычная: всегда русский. Язык из vk_language / браузера давал
    // английский у игроков с русским браузером (английский интерфейс ВК, iframe без параметров)
    function detectLanguage() {
        return "ru";
    }

    function notifyPause() {
        if (listener)
            listener.onPauseChanged(adOpen || viewHidden);
    }

    function setAdOpen(open) {
        adOpen = open;
        notifyPause();
    }

    function init() {
        if (typeof vkBridge === "undefined") {
            log("VK Bridge not loaded, running without it");
            ready = true;
            return;
        }
        var timeout = setTimeout(function () {
            log("VKWebAppInit timeout, running without VK");
            ready = true;
        }, SDK_TIMEOUT_MS);

        vkBridge.subscribe(function (event) {
            var type = event && event.detail ? event.detail.type : null;
            if (type === "VKWebAppViewHide") {
                viewHidden = true;
                notifyPause();
            } else if (type === "VKWebAppViewRestore") {
                viewHidden = false;
                notifyPause();
            }
        });

        vkBridge.send("VKWebAppInit", {}).then(function () {
            clearTimeout(timeout);
            vk = vkBridge;
            log("VK Bridge initialized, language " + language);
            ready = true;
            // Заранее подгружаем рекламу: без проверки первый показ часто не находит объявление
            preloadAd("interstitial");
            preloadAd("reward");
        }).catch(function (e) {
            clearTimeout(timeout);
            log("VKWebAppInit failed: " + JSON.stringify(e));
            ready = true;
        });
    }

    function preloadAd(format) {
        if (!vk)
            return;
        vk.send("VKWebAppCheckNativeAds", {ad_format: format}).catch(function (e) {
            log("Check " + format + " failed: " + JSON.stringify(e));
        });
    }

    // Облачный прогресс: запись разрешена только после успешного чтения, иначе меньший
    // прогресс с нового устройства затрет облачный до того, как игра его восстановит
    var progressCallback = null;
    var progressLoaded = false;
    var progressLoading = false;

    function requestProgress() {
        if (!vk || !progressCallback || progressLoaded || progressLoading)
            return;
        progressLoading = true;
        vk.send("VKWebAppStorageGet", {keys: PROGRESS_KEYS}).then(function (data) {
            progressLoading = false;
            progressLoaded = true;
            var map = {};
            var keys = data && data.keys ? data.keys : [];
            for (var i = 0; i < keys.length; i++)
                map[keys[i].key] = keys[i].value;
            progressCallback(PROGRESS_KEYS.map(function (key) {
                return map[key] ? map[key] : null;
            }));
        }).catch(function (e) {
            progressLoading = false;
            log("Load progress failed: " + JSON.stringify(e));
        });
    }

    window.MagicCircusPlatform = {
        config: {
            // Баннер внутри игры: true - игра оставит внизу место под него
            internalBanner: false
        },

        isReady: function () {
            return ready;
        },

        getLanguage: function () {
            return language;
        },

        // Реклама или сворачивание могли случиться раньше, чем игра подпишется
        setListener: function (gameListener) {
            listener = gameListener;
            if (adOpen || viewHidden)
                notifyPause();
        },

        gameReady: function () {
        },

        // false - не показали: игра попробует на следующем выходе из уровня
        showInterstitial: function () {
            if (!vk || adOpen)
                return false;
            var sinceStart = Date.now() - startTime;
            if (sinceStart < INTERSTITIAL_START_DELAY_MS) {
                log("Interstitial skipped: " + Math.round(sinceStart / 1000) + " sec after start");
                return false;
            }
            var sinceLast = Date.now() - lastInterstitialTime;
            if (sinceLast < INTERSTITIAL_INTERVAL_MS) {
                log("Interstitial skipped: " + Math.round(sinceLast / 1000) + " sec after previous");
                return false;
            }
            lastInterstitialTime = Date.now();
            setAdOpen(true);
            vk.send("VKWebAppShowNativeAds", {ad_format: "interstitial"}).then(function () {
                setAdOpen(false);
                preloadAd("interstitial");
            }).catch(function (e) {
                log("Interstitial failed: " + JSON.stringify(e));
                setAdOpen(false);
                preloadAd("interstitial");
            });
            return true;
        },

        // Награда - после закрытия видео, если ВК подтвердил просмотр (result)
        showRewarded: function () {
            if (!vk || adOpen)
                return;
            setAdOpen(true);
            vk.send("VKWebAppShowNativeAds", {ad_format: "reward"}).then(function (data) {
                setAdOpen(false);
                if (data && data.result && listener)
                    listener.onRewarded();
                preloadAd("reward");
            }).catch(function (e) {
                log("Rewarded failed: " + JSON.stringify(e));
                setAdOpen(false);
                preloadAd("reward");
            });
        },

        // Баннер снизу. layout_type "resize": ВК уменьшает окно игры под баннер, а не
        // перекрывает ее низ (на телефоне); игра перестраивается под новый размер сама
        showBanner: function () {
            if (!vk || bannerShown)
                return;
            bannerShown = true;
            vk.send("VKWebAppShowBannerAd", {banner_location: "bottom", layout_type: "resize"})
                .then(function (data) {
                    log("Banner shown: " + JSON.stringify(data));
                }).catch(function (e) {
                    bannerShown = false;
                    log("Banner failed: " + JSON.stringify(e));
                });
        },

        // Реклама отключена покупкой
        hideBanner: function () {
            if (!vk || !bannerShown)
                return;
            bannerShown = false;
            vk.send("VKWebAppHideBannerAd", {}).catch(function (e) {
                log("Hide banner failed: " + JSON.stringify(e));
            });
        },

        // callback(values) - 8 значений в порядке PROGRESS_KEYS
        loadProgress: function (callback) {
            if (!vk)
                return;
            progressCallback = callback;
            requestProgress();
        },

        saveProgress: function (values) {
            if (!vk)
                return;
            if (!progressLoaded) {
                log("Save progress skipped: cloud progress not loaded yet");
                requestProgress();
                return;
            }
            // VKWebAppStorageSet - по одному ключу за вызов
            for (var i = 0; i < PROGRESS_KEYS.length; i++) {
                vk.send("VKWebAppStorageSet", {key: PROGRESS_KEYS[i], value: String(values[i])})
                    .catch(function (e) {
                        log("Save progress failed: " + JSON.stringify(e));
                    });
            }
        }
    };

    init();
})();
