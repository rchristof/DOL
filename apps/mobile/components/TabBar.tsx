import { View, Pressable, Text, StyleSheet } from "react-native";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";

// Use:
/* 
<Tabs
    tabBar={(props) => <TabBar {...props} />}
    screenOptions={{}}
>
    <Tabs.Screen>...</Tabs.Screen>
</Tabs> 
*/

export function TabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  return (
    <View style={styles.container}>
      {state.routes.map((route, index) => {
        const isFocused = state.index === index;
        const { options } = descriptors[route.key];

        const label =
          typeof options.tabBarLabel === "string"
            ? options.tabBarLabel
            : typeof options.title === "string"
              ? options.title
              : route.name;

        const onPress = () => {
          const event = navigation.emit({
            type: "tabPress",
            target: route.key,
            canPreventDefault: true,
          });

          if (!isFocused && !event.defaultPrevented) {
            navigation.navigate(route.name);
          }
        };

        const icon = options.tabBarIcon?.({
          focused: isFocused,
          color: isFocused ? "#f97316" : "#94a3b8",
          size: 22,
        });

        return (
          <Pressable key={route.key} onPress={onPress} style={styles.item}>
            {icon}
            <Text style={[styles.label, isFocused && styles.labelActive]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    margin: 16,
    padding: 12,
    borderRadius: 20,
    backgroundColor: "#081019",
    justifyContent: "space-around",
    alignItems: "center",
  },
  item: {
    alignItems: "center",
    gap: 6,
  },
  label: {
    color: "#94a3b8",
    fontSize: 12,
  },
  labelActive: {
    color: "#f97316",
    fontWeight: "700",
  },
});
