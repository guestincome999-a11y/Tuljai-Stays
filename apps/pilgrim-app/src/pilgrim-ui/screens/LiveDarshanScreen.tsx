import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { usePublicSettings } from '../../settings/usePublicSettings';
import { ui } from '../components';

export function LiveDarshanScreen() {
  const router = useRouter();
  const { liveDarshanStreamUrl } = usePublicSettings();
  const [failed, setFailed] = useState(false);
  const [connecting, setConnecting] = useState(true);
  const [retry, setRetry] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const player = useVideoPlayer(liveDarshanStreamUrl, (instance) => {
    instance.loop = false;
  });

  useEffect(() => {
    setFailed(false);
    setConnecting(true);
    const subscription = player.addListener('statusChange', (event) => {
      if (event.status === 'readyToPlay') {
        setConnecting(false);
        setFailed(false);
      } else if (event.status === 'error') {
        setConnecting(false);
        setFailed(true);
      } else if (event.status === 'loading') {
        setConnecting(true);
      }
    });
    const playingSubscription = player.addListener('playingChange', (event) =>
      setIsPlaying(event.isPlaying),
    );
    return () => {
      subscription.remove();
      playingSubscription.remove();
    };
  }, [player, retry, liveDarshanStreamUrl]);

  useFocusEffect(
    useCallback(() => {
      player.play();
      return () => player.pause();
    }, [player]),
  );

  function reconnect() {
    setFailed(false);
    setConnecting(true);
    player.replace({ uri: liveDarshanStreamUrl });
    player.play();
    setRetry((value) => value + 1);
  }

  return (
    <View className="flex-1 bg-warm-50 px-5 pb-8 pt-5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        className="mb-4 min-h-11 flex-row items-center gap-2 self-start"
        onPress={() => router.back()}
      >
        <MaterialCommunityIcons color={ui.maroon} name="arrow-left" size={22} />
        <Text className="font-bold text-maroon-700">Back</Text>
      </Pressable>
      <View className="mb-5 flex-row items-center gap-3">
        <MaterialCommunityIcons color={ui.maroon} name="television-play" size={28} />
        <View>
          <Text className="text-xl font-extrabold text-warm-900">Live Darshan</Text>
          <Text className="text-sm text-warm-500">Shri Tulja Bhavani Temple</Text>
        </View>
      </View>
      <View className="relative aspect-video w-full overflow-hidden rounded-2xl bg-black">
        {!failed ? (
          <VideoView
            player={player}
            nativeControls
            contentFit="contain"
            style={{ height: '100%', width: '100%' }}
            fullscreenOptions={{ enable: true, orientation: 'landscape', autoExitOnRotate: true }}
          />
        ) : null}
        {connecting && !failed ? (
          <View className="absolute inset-0 items-center justify-center bg-black/70">
            <ActivityIndicator color="white" size="large" />
            <Text className="mt-3 text-sm font-semibold text-white">
              Connecting to the live stream…
            </Text>
          </View>
        ) : null}
        {failed ? (
          <View className="absolute inset-0 items-center justify-center gap-3 bg-warm-900 px-6">
            <MaterialCommunityIcons color="white" name="cloud-alert-outline" size={34} />
            <Text className="text-center text-base font-bold text-white">
              Live Darshan is temporarily unavailable
            </Text>
            <Text className="text-center text-sm text-white/80">
              Please check your connection and try again.
            </Text>
            <Pressable
              accessibilityRole="button"
              className="mt-1 min-h-11 flex-row items-center gap-2 rounded-xl bg-white px-4"
              onPress={reconnect}
            >
              <MaterialCommunityIcons color={ui.maroon} name="refresh" size={20} />
              <Text className="font-bold text-maroon-700">Reconnect</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
      <View className="mt-4 flex-row items-center justify-between rounded-2xl bg-white p-4">
        <View className="flex-row items-center gap-2">
          <MaterialCommunityIcons
            color={ui.maroon}
            name={isPlaying ? 'pause-circle-outline' : 'play-circle-outline'}
            size={24}
          />
          <Text className="text-sm font-bold text-warm-800">
            {isPlaying ? 'Playing live stream' : 'Live stream'}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? 'Pause live darshan' : 'Play live darshan'}
          onPress={() => (isPlaying ? player.pause() : player.play())}
        >
          <MaterialCommunityIcons color={ui.maroon} name={isPlaying ? 'pause' : 'play'} size={26} />
        </Pressable>
      </View>
    </View>
  );
}
